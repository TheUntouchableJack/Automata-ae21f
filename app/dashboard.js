// ===== Translation =====
// The translated string for key, or the English fallback. I18n.t answers with the key
// itself until the language file has loaded, so that answer means "use the fallback".
function dashT(key, fallback) {
    const v = (window.I18n && window.I18n.t) ? window.I18n.t(key) : null;
    return (v && v !== key) ? v : fallback;
}

// ===== Dashboard Initialization =====
let currentUser = null;
let currentOrganization = null;
let currentUsage = null;
let orgLimits = null;
let isSubmitting = false;  // Guard against double-submit
let currentApp = null;      // User's current loyalty app (for charts/preview)
let allApps = [];            // All org apps (for aggregate metrics + switcher)
let memberGrowthChart = null;
let tierDistributionChart = null;
let currentPeriodDays = 7; // Default chart period (matches 7D active button)
let isAutoCreating = false; // Guard against double auto-creation

/** Initialize dashboard — auth, load org data, setup sidebar, track activity, process onboarding. */
async function initDashboard() {
    // Require authentication
    currentUser = await requireAuth();
    if (!currentUser) return;

    // Show onboarding transition if arriving from email confirmation
    if (sessionStorage.getItem('show_onboarding_transition') && typeof OnboardingTransition !== 'undefined') {
        sessionStorage.removeItem('show_onboarding_transition');
        // Show transition overlay (runs visually while dashboard loads underneath)
        OnboardingTransition.show();
    }

    // Load user info and organization in parallel (optimized)
    const [userInfo, orgData] = await Promise.all([
        AppUtils.loadUserInfo(currentUser.id, currentUser.email),
        AppUtils.loadOrganization(supabase, currentUser.id)
    ]);

    currentOrganization = orgData.organization;
    orgLimits = orgData.limits;

    // Track activity for churn scoring
    if (currentOrganization?.id) {
        supabase.rpc('update_org_activity', { p_org_id: currentOrganization.id }).then(() => {});
    }

    // Initialize sidebar with user data (including role for admin features)
    if (typeof AppSidebar !== 'undefined') {
        AppSidebar.init({
            name: userInfo.fullName,
            email: currentUser.email,
            organization: currentOrganization,
            role: orgData.role,
            isAdmin: userInfo.profile?.is_admin === true
        });
    }

    // Capture business context before onboarding clears it (for reward proposals)
    if (typeof OnboardingProcessor !== 'undefined' && OnboardingProcessor.hasPendingOnboarding()) {
        const obData = OnboardingProcessor.getPendingData();
        if (obData?.businessContext?.industry) {
            sessionStorage.setItem('onboarding_industry', obData.businessContext.industry);
        }
    }

    // Process pending onboarding (if user just signed up with onboarding data)
    const onboardingResult = await processPendingOnboarding();

    // If onboarding created a project, redirect to it with guided mode
    if (onboardingResult?.project && onboardingResult?.automations?.length > 0) {
        // Celebrate the successful onboarding!
        if (typeof celebrateBig === 'function') {
            celebrateBig();
        }

        // Redirect to rewards page to review AI-proposed rewards
        setTimeout(() => {
            window.location.href = '/app/rewards.html?onboarding=true';
        }, 1500);
        return;
    }

    // Load usage data, projects, and app metrics in parallel (optimized)
    await Promise.all([
        loadUsageData(),
        loadProjects(),
        loadAppMetrics()
    ]);

    // The paid plan they clicked on Pricing, offered once their app is live (plan-offer.js).
    // After loadAppMetrics: it covers the publish redirect (?app=…#qr) and the skip path,
    // whose auto-created app is published. Never blocks the dashboard.
    if (typeof PlanOffer !== 'undefined' && currentOrganization) {
        PlanOffer.mount({
            container: document.getElementById('plan-offer'),
            user: currentUser,
            org: currentOrganization,
            role: orgData.role,
            isSuperAdmin: userInfo.profile?.is_admin === true,
            hasPublishedApp: allApps.some(a => a.is_published)
        }).catch(e => console.warn('[Dashboard] Plan offer skipped:', e));
    }

    // Initialize AI Intelligence Feed (admin only)
    if (typeof AIFeed !== 'undefined' && currentOrganization) {
        AIFeed.init(currentOrganization.id, orgData.role);
    }

    // Setup event listeners
    setupEventListeners();

    // Check for deleted project (redirect from project.js soft delete)
    checkForDeletedProject();

    // Show coaching tour for new users with no projects
    showCoachingTourIfNeeded();
}

// ===== Check for Deleted Project (Undo Toast) =====
function checkForDeletedProject() {
    const urlParams = new URLSearchParams(window.location.search);
    const deletedName = urlParams.get('deleted');
    const deletedId = urlParams.get('deletedId');

    if (deletedName && deletedId && typeof UndoToast !== 'undefined') {
        // Clean URL without reloading
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, '', cleanUrl);

        // Show undo toast
        UndoToast.show({
            message: `"${deletedName}" deleted`,
            entityType: 'projects',
            entityId: deletedId,
            entityName: deletedName,
            onUndo: async () => {
                // Reload projects list after restore
                await loadProjects();
            }
        });
    }
}

// ===== Process Pending Onboarding =====
async function processPendingOnboarding() {
    if (typeof OnboardingProcessor === 'undefined') return null;
    if (!OnboardingProcessor.hasPendingOnboarding()) return null;
    if (!currentOrganization) return null;

    return await OnboardingProcessor.process(currentOrganization.id, supabase);
}

// ===== Coaching Tour =====
function showCoachingTourIfNeeded() {
    if (typeof Coaching === 'undefined') return;

    // Check if we have any projects
    const projectsGrid = document.getElementById('projects-grid');
    const emptyState = document.getElementById('empty-state');

    // Show tour if empty state is visible (no projects)
    if (emptyState && emptyState.style.display !== 'none') {
        // Slight delay to ensure UI is ready
        setTimeout(() => {
            Coaching.showTour('dashboard');
        }, 500);
    }
}

// Use shared utilities for loadOrganization
// See: /app/utils.js

// ===== Load Usage Data =====
async function loadUsageData() {
    if (!currentOrganization) return;

    try {
        // Try to get current usage period
        const { data: usage, error } = await supabase
            .rpc('get_current_usage', { org_id: currentOrganization.id });

        if (error) {
            // If RPC doesn't exist yet, calculate manually
            await calculateUsageManually();
            return;
        }

        currentUsage = usage;

        // Update snapshot counts (non-blocking)
        await supabase.rpc('update_usage_snapshots', { org_id: currentOrganization.id });

        // Re-fetch updated usage
        const { data: updatedUsage, error: refetchError } = await supabase
            .rpc('get_current_usage', { org_id: currentOrganization.id });

        if (!refetchError && updatedUsage) {
            currentUsage = updatedUsage;
        }

        renderUsageDashboard();
    } catch (error) {
        console.error('Error loading usage data:', error);
        // Fall back to manual calculation
        await calculateUsageManually();
    }
}

// ===== Load App Metrics (SMB Dashboard) =====
async function loadAppMetrics() {
    if (!currentOrganization) return;

    try {
        // Get ALL the organization's customer apps (no limit)
        const { data: apps, error: appsError } = await supabase
            .from('customer_apps')
            .select('id, name, slug, description, is_published, is_active, branding, settings, created_at')
            .eq('organization_id', currentOrganization.id)
            .is('deleted_at', null)
            .order('created_at', { ascending: false });

        if (appsError) {
            console.error('Error fetching apps:', appsError);
            return;
        }

        if (!apps || apps.length === 0) {
            // Fresh signup — always show preview panel
            localStorage.removeItem('previewHidden');
            // Auto-create default loyalty app for first-time users
            console.log('[Dashboard] No apps found, auto-creating default app...');
            const newApp = await autoCreateDefaultApp();
            if (!newApp) {
                console.warn('[Dashboard] Auto-create failed, showing manual state');
                showNoAppState();
                return;
            }
            currentApp = newApp;
            allApps = [newApp];

            // Seed default rewards in background. (Starter automations were seeded here into
            // `automations` until 2026-11-26: every insert had failed since a1eb716, and a row with no
            // project is never listed or run. Lifecycle automations live in automation_definitions.)
            seedDefaultRewards(newApp.id).catch(e => console.error('[Dashboard] Reward seeding error:', e));

            // Seed AI reward proposals based on industry (if onboarding context available)
            const onboardingIndustry = sessionStorage.getItem('onboarding_industry');
            if (onboardingIndustry) {
                seedAiRewardProposals(newApp.id, currentOrganization.id, onboardingIndustry)
                    .catch(e => console.error('[Dashboard] AI reward proposal seeding error:', e));
                sessionStorage.removeItem('onboarding_industry');
            }

            // Show success toast
            const toastMsg = dashT('dashboard.appAutoCreated', 'Your loyalty program is ready! Customize it anytime.');
            if (typeof AppUtils !== 'undefined' && AppUtils.showToast) {
                AppUtils.showToast(toastMsg, 'success');
            }
        } else {
            // ?app=<id> (the builder's "Publish & Get My QR Code" sends it) picks
            // that app; otherwise the newest.
            const wantedAppId = new URLSearchParams(window.location.search).get('app');
            currentApp = (wantedAppId && apps.find(a => a.id === wantedAppId)) || apps[0];
            allApps = apps;
        }

        // Show the metrics section
        const metricsSection = document.getElementById('app-metrics-section');
        if (metricsSection) {
            metricsSection.style.display = 'block';
        }

        // Load dashboard summary
        await loadDashboardSummary();

        // Customer cap warning (80% and full), then the owner's own numbers (the Free card, the
        // week panel, a line on the cap warning). Not awaited: they never block the page.
        loadMemberCapWarning().then(loadUpgradeSignals);

        // Load member growth chart
        await loadMemberGrowthChart(currentPeriodDays);

        // Load recent activity
        await loadRecentActivity();

        // Setup chart period selector
        setupChartPeriodSelector();

        // Show preview panel
        showPreviewPanel();

        // Setup app switcher (if multiple apps)
        setupAppSwitcher();

    } catch (error) {
        console.error('Error loading app metrics:', error);
    }
}

// ===== Show No App State =====
function showNoAppState() {
    const metricsSection = document.getElementById('app-metrics-section');
    if (!metricsSection) return;

    metricsSection.style.display = 'block';
    metricsSection.querySelector('.container').innerHTML = `
        <div class="no-app-state">
            <div class="no-app-state-icon">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                    <line x1="12" y1="8" x2="12" y2="16"/>
                    <line x1="8" y1="12" x2="16" y2="12"/>
                </svg>
            </div>
            <h3 data-i18n="dashboard.noAppTitle">Create Your Loyalty Program</h3>
            <p data-i18n="dashboard.noAppDesc">Set up your first customer app to start tracking members, visits, and rewards.</p>
            <a href="/app/app-builder.html" class="btn btn-primary">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="12" y1="5" x2="12" y2="19"/>
                    <line x1="5" y1="12" x2="19" y2="12"/>
                </svg>
                <span data-i18n="dashboard.createApp">Create App</span>
            </a>
        </div>
    `;

    // Re-apply translations
    if (typeof i18n !== 'undefined' && i18n.updatePageTranslations) {
        i18n.updatePageTranslations();
    }
}

// ===== Auto-Create Default Loyalty App =====
async function autoCreateDefaultApp() {
    if (!currentOrganization) {
        console.warn('[Dashboard] autoCreateDefaultApp: no currentOrganization');
        return null;
    }
    if (isAutoCreating) {
        console.warn('[Dashboard] autoCreateDefaultApp: already in progress');
        return null;
    }
    isAutoCreating = true;
    console.log('[Dashboard] Auto-creating app for org:', currentOrganization.id, currentOrganization.name);

    try {
        // Generate name and slug from organization name
        const orgName = currentOrganization.name || 'My Business';
        const businessName = orgName.replace(/'s Organization$/i, '').trim() || 'My Business';
        const appName = `${businessName} Rewards`;
        const slug = generateSlug(appName);

        const features = {
            points_enabled: true,
            leaderboard_enabled: true,
            rewards_enabled: true,
            menu_enabled: false,
            announcements_enabled: true,
            referrals_enabled: false
        };

        const settings = {
            points_per_scan: 10,
            points_per_dollar: 1,
            welcome_points: 50,
            daily_scan_limit: 1,
            require_email: true,
            require_phone: false,
            tier_thresholds: { silver: 500, gold: 1500, platinum: 5000 }
        };

        const branding = {
            primary_color: '#7c3aed',
            secondary_color: '#1e293b',
            logo_url: null,
            logo_fit: 'contain',
            favicon_url: null,
            custom_css: null,
            business_info: {}
        };

        const appData = {
            organization_id: currentOrganization.id,
            name: appName,
            slug: slug,
            description: `Loyalty rewards program for ${businessName}`,
            app_type: 'loyalty',
            features: features,
            settings: settings,
            branding: branding,
            is_active: true,
            is_published: true
        };

        const { data, error } = await supabase
            .from('customer_apps')
            .insert([appData])
            .select()
            .single();

        if (error) {
            // Slug collision - retry with random suffix
            if (error.code === '23505' && error.message.includes('slug')) {
                appData.slug = slug + '-' + Math.random().toString(36).substring(2, 6);
                const { data: retryData, error: retryError } = await supabase
                    .from('customer_apps')
                    .insert([appData])
                    .select()
                    .single();

                if (retryError) throw retryError;
                return retryData;
            }
            throw error;
        }

        return data;
    } catch (err) {
        console.error('Failed to auto-create loyalty app:', err);
        return null;
    } finally {
        isAutoCreating = false;
    }
}

const generateSlug = AppUtils.generateSlug;

// ===== Seed Default Rewards =====
async function seedDefaultRewards(appId) {
    const defaults = [
        { name: 'Free Item', description: 'Redeem for a free item of your choice', points_cost: 100, tier_required: null, display_order: 0 },
        { name: '10% Off', description: 'Get 10% off your next purchase', points_cost: 50, tier_required: null, display_order: 1 },
        { name: 'VIP Treatment', description: 'Exclusive VIP experience on your next visit', points_cost: 250, tier_required: 'silver', display_order: 2 }
        // No 0-point "Birthday Bonus": with no cap, every member could redeem it every day.
        // member_redeem_reward refuses points_cost < 1 since 20261122000005.
    ];

    const rewards = defaults.map(r => ({
        app_id: appId,
        ...r,
        is_active: true
    }));

    const { error } = await supabase
        .from('app_rewards')
        .insert(rewards);

    if (error) console.error('[Dashboard] Failed to seed rewards:', error);
    else console.log('[Dashboard] Seeded', rewards.length, 'default rewards');
}

// ===== Seed AI Reward Proposals (Industry-Specific) =====
const INDUSTRY_REWARD_PROPOSALS = {
    food: [
        { reward_name: 'Free Appetizer', description: 'Complimentary starter with any entree', points_cost: 100, category: 'food', reasoning: 'Appetizers have high margins and encourage larger orders' },
        { reward_name: '20% Off Next Visit', description: 'Discount on your next meal', points_cost: 150, category: 'discount', reasoning: 'Percentage discounts drive repeat visits within 7 days' },
        { reward_name: 'Free Dessert', description: 'Any dessert on the house', points_cost: 75, category: 'food', reasoning: 'Low-cost reward that creates a memorable dining experience' }
    ],
    retail: [
        { reward_name: '15% Off Purchase', description: 'Discount on any single item', points_cost: 120, category: 'discount', reasoning: 'Percentage discounts are retail gold — customers spend 20% more to earn the discount' },
        { reward_name: 'Free Gift Wrapping', description: 'Complimentary gift wrap service', points_cost: 50, category: 'experience', reasoning: 'Zero-cost perk that increases perceived value' },
        { reward_name: 'Early Access Sale', description: 'Shop sales 24 hours before public', points_cost: 200, category: 'experience', reasoning: 'Exclusivity drives loyalty — VIP feeling at zero cost' }
    ],
    health: [
        { reward_name: 'Free Consultation Add-on', description: 'Complimentary extra service during visit', points_cost: 150, category: 'experience', reasoning: 'Upsells naturally when customers experience premium service' },
        { reward_name: '15% Off Next Visit', description: 'Discount on your next appointment', points_cost: 120, category: 'discount', reasoning: 'Rebooking discounts reduce churn by 25%' },
        { reward_name: 'Priority Booking', description: 'Book preferred time slots before others', points_cost: 100, category: 'experience', reasoning: 'Scheduling priority costs nothing but feels premium' }
    ],
    service: [
        { reward_name: '10% Off Next Service', description: 'Discount on your next booking', points_cost: 100, category: 'discount', reasoning: 'Universal reward that drives return visits' },
        { reward_name: 'Priority Scheduling', description: 'Get preferred time slots', points_cost: 120, category: 'experience', reasoning: 'Costs nothing to offer but creates VIP feeling' },
        { reward_name: 'Free Upgrade', description: 'Complimentary upgrade on your next service', points_cost: 150, category: 'experience', reasoning: 'Upgrades showcase premium offerings and drive future upsells' }
    ]
};

async function seedAiRewardProposals(appId, orgId, industry) {
    const proposals = INDUSTRY_REWARD_PROPOSALS[industry] || INDUSTRY_REWARD_PROPOSALS.service;

    for (const r of proposals) {
        const { error } = await supabase
            .from('reward_suggestions')
            .insert({
                app_id: appId,
                organization_id: orgId,
                member_id: null,
                reward_name: r.reward_name,
                description: r.description,
                suggested_points: r.points_cost,
                category: r.category,
                source_type: 'ai_proactive',
                ai_proposal: {
                    reward_name: r.reward_name,
                    description: r.description,
                    points_cost: r.points_cost,
                    category: r.category,
                    reasoning: r.reasoning
                },
                status: 'new'
            });

        if (error) console.error('[Dashboard] Failed to seed reward proposal:', error);
    }
    console.log('[Dashboard] Seeded', proposals.length, 'AI reward proposals for industry:', industry);
}

// ===== Preview Panel =====
function showPreviewPanel() {
    if (!currentApp) return;

    const previewCol = document.getElementById('dashboard-preview-col');
    const toggleBtn = document.getElementById('preview-toggle-btn');
    const grid = document.getElementById('dashboard-with-preview');
    if (!previewCol) return;

    // Always update content (splash, QR, URL, visibility)
    updatePreviewContent(previewCol, toggleBtn, grid);

    // Only attach event listeners once
    if (previewCol.dataset.listenersAttached) return;
    previewCol.dataset.listenersAttached = 'true';

    // Open in new tab
    const openTabBtn = document.getElementById('preview-open-tab-btn');
    if (openTabBtn) {
        openTabBtn.addEventListener('click', () => {
            window.open(`/customer-app/index.html?preview=true&app_id=${currentApp.id}&published=${currentApp.is_published ? '1' : '0'}`, '_blank');
        });
    }

    // Copy link
    const copyBtn = document.getElementById('preview-copy-url-btn');
    if (copyBtn) {
        copyBtn.addEventListener('click', () => {
            const url = `${window.location.origin}/a/${currentApp.slug}`;
            navigator.clipboard.writeText(url).then(() => {
                const origText = copyBtn.textContent;
                copyBtn.textContent = dashT('dashboard.previewCopied', 'Copied!');
                setTimeout(() => { copyBtn.textContent = origText; }, 2000);
            }).catch(() => {
                if (typeof AppUtils !== 'undefined' && AppUtils.showToast) {
                    AppUtils.showToast('Could not copy — please copy the URL manually', 'error');
                }
            });
        });
    }

    // QR code buttons
    const downloadQRBtn = document.getElementById('preview-download-qr-btn');
    if (downloadQRBtn) {
        downloadQRBtn.addEventListener('click', downloadPreviewQR);
    }

    const printQRBtn = document.getElementById('preview-print-qr-btn');
    if (printQRBtn) {
        printQRBtn.addEventListener('click', printPreviewQR);
    }

    const regenerateQRBtn = document.getElementById('preview-regenerate-qr-btn');
    if (regenerateQRBtn) {
        regenerateQRBtn.addEventListener('click', () => {
            generatePreviewQR();
            if (typeof AppUtils !== 'undefined' && AppUtils.showToast) {
                AppUtils.showToast('QR code regenerated', 'success');
            }
        });
    }

    // Hide preview button
    const hideBtn = document.getElementById('preview-hide-btn');
    if (hideBtn) {
        hideBtn.addEventListener('click', hidePreviewPanel);
    }

    // Header toggle button (restore preview)
    if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
            // If app is published, launch customer app in new tab
            if (currentApp?.is_published && currentApp?.slug) {
                window.open(`${window.location.origin}/a/${currentApp.slug}`, '_blank');
                return;
            }
            // Otherwise, restore preview panel
            localStorage.removeItem('previewHidden');
            previewCol.style.display = 'flex';
            if (grid) grid.style.gridTemplateColumns = '';
            toggleBtn.style.display = 'none';
            previewCol.classList.add('open');
        });
    }
}

// ===== Update Preview Content (safe to call multiple times) =====
function updatePreviewContent(previewCol, toggleBtn, grid) {
    if (!currentApp) return;

    if (!previewCol) previewCol = document.getElementById('dashboard-preview-col');
    if (!toggleBtn) toggleBtn = document.getElementById('preview-toggle-btn');
    if (!grid) grid = document.getElementById('dashboard-with-preview');

    // Check if user previously hid the preview. A draft ignores it: "not live
    // yet" is the one thing an owner must see. So does arriving from publish (#qr).
    const isDraft = !currentApp.is_published;
    const wantsQR = window.location.hash === '#qr';
    if (wantsQR) localStorage.removeItem('previewHidden');
    const isHidden = !isDraft && localStorage.getItem('previewHidden') === 'true';
    if (isHidden) {
        previewCol.style.display = 'none';
        if (grid) grid.style.gridTemplateColumns = '1fr';
        if (toggleBtn) toggleBtn.style.display = 'inline-flex';
    } else {
        previewCol.style.display = 'flex';
        if (grid) grid.style.gridTemplateColumns = '1fr 340px';
        if (toggleBtn) toggleBtn.style.display = 'none';
    }

    // Render branded splash
    const splash = document.getElementById('preview-splash');
    if (splash) {
        const branding = currentApp.branding || {};
        const primaryColor = branding.primary_color || '#7c3aed';
        const logoUrl = branding.logo_url;
        const appName = currentApp.name || 'My App';
        const initial = appName.charAt(0).toUpperCase();
        const rewardsLabel = dashT('dashboard.rewardsProgram', 'Rewards Program');
        const isPublished = currentApp.is_published;
        const buttonLabel = isPublished
            ? dashT('dashboard.launchApp', 'Launch App')
            : dashT('dashboard.previewButton', 'Preview');
        const buttonUrl = isPublished
            ? `${window.location.origin}/a/${currentApp.slug}`
            : `/customer-app/index.html?preview=true&app_id=${currentApp.id}&published=0`;

        splash.style.backgroundColor = primaryColor;
        splash.innerHTML = `
            <div class="preview-splash-logo">
                ${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(appName)}">` : `<span>${initial}</span>`}
            </div>
            <div class="preview-splash-name">${escapeHtml(appName)}</div>
            <div class="preview-splash-subtitle">${escapeHtml(rewardsLabel)}</div>
            <button class="preview-splash-btn${isPublished ? ' published' : ''}" id="preview-splash-btn">${escapeHtml(buttonLabel)}</button>
        `;

        document.getElementById('preview-splash-btn')?.addEventListener('click', () => {
            window.open(buttonUrl, '_blank');
        });

        // Update header toggle button text too
        const toggleBtnText = document.querySelector('#preview-toggle-btn span');
        if (toggleBtnText) {
            toggleBtnText.textContent = isPublished
                ? dashT('dashboard.launchApp', 'Launch App')
                : dashT('dashboard.previewMobileToggle', 'Preview App');
        }
    }

    // Edit button -> app-builder with app ID
    const editBtn = document.getElementById('preview-edit-btn');
    if (editBtn && currentApp.id) {
        editBtn.href = `/app/app-builder.html?id=${currentApp.id}`;
    }

    // A draft has no public page: /a/{slug} answers "This app doesn't exist".
    // So no QR, no link, no Copy — "not live yet" and the way to publish instead.
    const draftNotice = document.getElementById('preview-draft-notice');
    const qrSection = document.getElementById('preview-qr-section');
    const footer = document.getElementById('preview-panel-footer');
    if (draftNotice) draftNotice.hidden = !isDraft;
    previewCol.classList.toggle('is-draft', isDraft);
    if (qrSection) qrSection.style.display = isDraft ? 'none' : '';
    if (footer) footer.style.display = isDraft ? 'none' : '';

    if (isDraft) {
        const publishBtn = document.getElementById('preview-draft-publish-btn');
        if (publishBtn) publishBtn.href = draftPublishUrl(currentApp.id);
        const qrContainer = document.getElementById('preview-qr-code');
        if (qrContainer) qrContainer.innerHTML = '';
        loadDraftRewards(currentApp.id);
    } else {
        const urlDisplay = document.getElementById('preview-url-display');
        if (urlDisplay) {
            const appUrl = `${window.location.origin}/a/${currentApp.slug}`;
            urlDisplay.textContent = appUrl;
            urlDisplay.title = appUrl;
        }
        generatePreviewQR();
        if (wantsQR) revealPreviewQR(previewCol);
    }

    // Re-apply translations
    if (typeof i18n !== 'undefined' && i18n.updatePageTranslations) {
        i18n.updatePageTranslations();
    }
}

// ===== Hide Preview Panel =====
function hidePreviewPanel() {
    const previewCol = document.getElementById('dashboard-preview-col');
    const toggleBtn = document.getElementById('preview-toggle-btn');
    const grid = document.getElementById('dashboard-with-preview');

    localStorage.setItem('previewHidden', 'true');

    if (previewCol) {
        previewCol.style.display = 'none';
        previewCol.classList.remove('open');
    }
    if (grid) grid.style.gridTemplateColumns = '1fr';
    if (toggleBtn) toggleBtn.style.display = 'inline-flex';
}

// ===== Customer cap =====
// org_member_usage returns check_member_limit, the cap join_app enforces (plan, AppSumo tier,
// override), so the warning and the "program is full" a customer would see can never disagree.
// It answers only the org's own members (NULL otherwise); check_member_limit itself is server-only.
// Returns null (no warning), or { level: 'near' | 'full', current, limit }.
function memberCapState(result) {
    if (!result) return null;
    const limit = Number(result.limit);
    const current = Number(result.current);
    if (!Number.isFinite(limit) || !Number.isFinite(current) || limit <= 0) return null; // -1 = unlimited
    if (current >= limit) return { level: 'full', current, limit };
    if (current >= Math.ceil(limit * 0.8)) return { level: 'near', current, limit };
    return null;
}

async function loadMemberCapWarning() {
    const box = document.getElementById('member-cap-warning');
    if (!box || !currentOrganization?.id) return;
    try {
        const { data, error } = await supabase.rpc('org_member_usage', { p_org_id: currentOrganization.id });
        if (error) return;
        const state = memberCapState(data);
        if (!state) { box.hidden = true; return; }

        const tr = (key, fallback, vars) => {
            let s = window.I18n?.t ? window.I18n.t(key, vars) : null;
            if (!s || s === key) s = fallback.replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? vars[k] : m));
            return s;
        };
        const vars = { current: state.current.toLocaleString(), limit: state.limit.toLocaleString() };
        const title = state.level === 'full'
            ? tr('dashboard.capFullTitle', 'Your program is full: {current} of {limit} customers', vars)
            : tr('dashboard.capNearTitle', "You've used {current} of your {limit} customer spots", vars);
        const desc = state.level === 'full'
            ? tr('dashboard.capFullDesc', "New customers can't join until you upgrade.", vars)
            : tr('dashboard.capNearDesc', "At {limit}, new customers can't join. Upgrade to keep growing.", vars);

        document.getElementById('member-cap-warning-title').textContent = title;
        document.getElementById('member-cap-warning-desc').textContent = desc;
        box.classList.toggle('is-full', state.level === 'full');
        box.hidden = false;
    } catch (e) {
        console.warn('[Dashboard] member cap check failed:', e);
    }
}

// ===== The owner's numbers at the upgrade point (get_upgrade_signals) =====
// One RPC, the org's members only. Pure copy rules first (tested), then the DOM.
function signalT(key, fallback, vars) {
    let s = window.I18n?.t ? window.I18n.t(key, vars) : null;
    if (!s || s === key) s = fallback.replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? vars[k] : m));
    return s;
}

/** The lapsed-regulars line, or '' when none. */
function lapsedLine(n) {
    if (!(n > 0)) return '';
    return n === 1
        ? signalT('dashboard.signalTitleOne', "1 regular hasn't been back in 3 weeks", { count: n })
        : signalT('dashboard.signalTitleMany', "{count} regulars haven't been back in 3 weeks", { count: n.toLocaleString() });
}

/**
 * The Free card: { title, desc, cta, href } or null. Shown on Free when regulars have lapsed and
 * Royal can do something about it: switch Win-Back on, or (on, but Free's 50 emails ran out or will)
 * Starter.
 */
function upgradeSignalCard(sig) {
    if (!sig || sig.plan !== 'free') return null;
    const lapsed = Number(sig.lapsed_21d) || 0;
    if (lapsed <= 0) return null;
    const title = lapsedLine(lapsed);
    if (!sig.winback_on) {
        return {
            title,
            desc: signalT('dashboard.signalDescOff', "Royal's Win-Back is ready: an email with 50 bonus points for regulars away 14 days. Free sends up to 50 a month."),
            cta: signalT('dashboard.signalCtaOn', 'Turn on Win-Back'),
            href: '/app/automations.html?view=lifecycle'
        };
    }
    const used = Number(sig.emails?.used) || 0;
    const limit = Number(sig.emails?.limit) || 0;
    const left = Math.max(0, limit - used);
    const blocked = Number(sig.quota_blocked_30d) || 0;
    if (blocked > 0) {
        return {
            title,
            desc: signalT('dashboard.signalDescBlocked', "{blocked} win-backs couldn't go out: Free sends {limit} emails a month. Starter sends 1,000.", { blocked: blocked.toLocaleString(), limit: limit.toLocaleString() }),
            cta: signalT('dashboard.signalCtaStarter', 'See Starter'),
            href: '/app/upgrade.html'
        };
    }
    if (lapsed > left) {
        return {
            title,
            desc: signalT('dashboard.signalDescShort', 'Free has {left} emails left this month. Starter sends 1,000.', { left: left.toLocaleString() }),
            cta: signalT('dashboard.signalCtaStarter', 'See Starter'),
            href: '/app/upgrade.html'
        };
    }
    return null;
}

/** The week panel: shown once an automation is on or anything happened. */
function royalWeekState(sig) {
    if (!sig || !sig.week) return null;
    const w = sig.week;
    const sent = Number(w.messages_sent) || 0;
    const points = Number(w.bonus_points) || 0;
    const back = Number(w.came_back) || 0;
    if (!sig.winback_on && sent === 0 && points === 0 && back === 0) return null;
    return { sent, points, back, quiet: sent === 0 && points === 0 && back === 0 };
}

async function loadUpgradeSignals() {
    if (!currentOrganization?.id) return;
    try {
        const { data, error } = await supabase.rpc('get_upgrade_signals', { p_org_id: currentOrganization.id });
        if (error || !data) return;

        const card = upgradeSignalCard(data);
        const box = document.getElementById('upgrade-signal');
        if (box) {
            if (card) {
                document.getElementById('upgrade-signal-title').textContent = card.title;
                document.getElementById('upgrade-signal-desc').textContent = card.desc;
                const cta = document.getElementById('upgrade-signal-cta');
                cta.textContent = card.cta;
                cta.setAttribute('href', card.href);
            }
            box.hidden = !card;
        }

        // The same line on the customer-cap warning when it shows.
        const extra = document.getElementById('member-cap-warning-extra');
        const capBox = document.getElementById('member-cap-warning');
        if (extra) {
            const line = lapsedLine(Number(data.lapsed_21d) || 0);
            extra.textContent = line ? `${line}.` : '';
            extra.hidden = !line || !capBox || capBox.hidden;
        }

        const week = royalWeekState(data);
        const panel = document.getElementById('royal-week');
        if (panel) {
            if (week) {
                document.getElementById('royal-week-sent').textContent = week.sent.toLocaleString();
                document.getElementById('royal-week-points').textContent = week.points.toLocaleString();
                document.getElementById('royal-week-back').textContent = week.back.toLocaleString();
                const note = document.getElementById('royal-week-note');
                const fewCustomers = (Number(data.members?.current) || 0) < 5;
                note.textContent = !week.quiet ? ''
                    : fewCustomers
                        ? signalT('dashboard.weekQuietNew', 'Royal starts as customers join: a welcome email right away, Win-Back after 14 days away, a birthday treat on the day.')
                        : signalT('dashboard.weekQuiet', 'Quiet so far. Win-Back checks every morning for regulars away 14 days.');
                note.hidden = !week.quiet;
            }
            panel.hidden = !week;
        }

        // A new owner's first week (defined below, after the draft state).
        if (typeof renderFirstWeek === 'function') renderFirstWeek(data);
    } catch (e) {
        console.warn('[Dashboard] upgrade signals skipped:', e);
    }
}

// ===== Draft state =====
// The builder publishes (publishApp sets is_published + is_active) and then
// comes back here to the QR (?app=<id>#qr). review=1 relabels its button.
function draftPublishUrl(appId) {
    return `/app/app-builder.html?id=${encodeURIComponent(appId)}&review=1`;
}

// The rewards customers will see once it's live. A failure leaves the list empty.
async function loadDraftRewards(appId) {
    const list = document.getElementById('preview-draft-rewards');
    if (!list) return;
    // window.I18n (i18n/i18n.js); the lowercase `i18n` the older code here checks is never defined.
    const tr = (key, fallback) => {
        const s = window.I18n?.t ? window.I18n.t(key) : null;
        return (s && s !== key) ? s : fallback;
    };
    try {
        const { data, error } = await supabase
            .from('app_rewards')
            .select('name, points_cost')
            .eq('app_id', appId)
            .eq('is_active', true)
            .is('deleted_at', null)
            .order('display_order', { ascending: true })
            .limit(5);
        if (error) throw error;
        // The owner may have switched apps while this ran.
        if (currentApp?.id !== appId) return;
        if (!data || data.length === 0) {
            list.innerHTML = `<li class="preview-draft-rewards-empty">${escapeHtml(tr('dashboard.draftNoRewards', 'No rewards yet. Add one before you publish.'))}</li>`;
            return;
        }
        const ptsLabel = tr('dashboard.draftPts', 'pts');
        list.innerHTML = data.map(r => `
            <li><span>${escapeHtml(r.name || '')}</span><span>${escapeHtml(String(r.points_cost ?? 0))} ${escapeHtml(ptsLabel)}</span></li>
        `).join('');
    } catch (e) {
        console.warn('[Dashboard] Could not load rewards for the draft panel:', e);
        list.innerHTML = '';
    }
}

// Arriving from "Publish & Get My QR Code": open the panel (a drawer on mobile)
// and bring the QR into view.
function revealPreviewQR(previewCol) {
    if (previewCol) previewCol.classList.add('open');
    const qr = document.getElementById('preview-qr-section');
    if (qr && typeof qr.scrollIntoView === 'function') {
        setTimeout(() => qr.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
    }
    history.replaceState(null, '', window.location.pathname + window.location.search);
}

// ===== Your first week (Round D) =====
// Five steps for an owner with no customers yet, all from data except the printed sign (this browser
// can't know a sign was printed). Hidden when all are done, at 10+ customers, or hidden by the owner.
const FIRST_WEEK_HIDE_AT = 10;

function firstWeekKey(kind, orgId) {
    return `royalty_first_week_${kind}_${orgId}`;
}

function firstWeekFlag(key) {
    try { return localStorage.getItem(key) === '1'; } catch (e) { return false; }
}

function setFirstWeekFlag(key) {
    try { localStorage.setItem(key, '1'); } catch (e) { /* private mode: the card just comes back */ }
}

/** The card's items, or null when it stays hidden. Pure. */
function firstWeekState({ apps, signals, ownerJoined, signPrinted, hidden }) {
    if (hidden || !signals) return null;
    const members = Number(signals.members?.current) || 0;
    if (members >= FIRST_WEEK_HIDE_AT) return null;
    const published = (apps || []).some(a => a && a.is_published);
    const items = [
        { key: 'publish', done: published },
        { key: 'sign', done: !!signPrinted, needsPublished: true },
        { key: 'join', done: !!ownerJoined, needsPublished: true },
        { key: 'five', done: members >= 5, needsPublished: true },
        { key: 'winback', done: !!signals.winback_on }
    ];
    const done = items.filter(i => i.done).length;
    if (done === items.length) return null;
    return { items, done, total: items.length, published };
}

const FIRST_WEEK_COPY = {
    publish: ['dashboard.firstWeekPublish', 'Publish your app', 'dashboard.firstWeekPublishCta', 'Review and publish'],
    sign: ['dashboard.firstWeekSign', 'Print your QR sign for the counter', 'dashboard.firstWeekSignCta', 'Print sign'],
    join: ['dashboard.firstWeekJoin', "Join as your first customer, and get Royal's welcome email", 'dashboard.firstWeekJoinCta', 'Open your app'],
    five: ['dashboard.firstWeekFive', 'Get 5 customers to join', 'dashboard.firstWeekFiveCta', 'Copy your link'],
    winback: ['dashboard.firstWeekWinback', 'Turn on Win-Back', 'dashboard.firstWeekWinbackCta', 'Automations']
};

async function renderFirstWeek(signals) {
    const box = document.getElementById('first-week');
    const list = document.getElementById('first-week-list');
    if (!box || !list || !currentOrganization?.id) return;
    const orgId = currentOrganization.id;
    const tr = (key, fallback, vars) => (typeof signalT === 'function' ? signalT(key, fallback, vars) : fallback);
    try {
        let ownerJoined = false;
        const appIds = (allApps || []).map(a => a && a.id).filter(Boolean);
        if (appIds.length && currentUser?.id) {
            const { count, error } = await supabase
                .from('app_members')
                .select('id', { count: 'exact', head: true })
                .in('app_id', appIds)
                .eq('user_id', currentUser.id)
                .is('deleted_at', null);
            if (!error) ownerJoined = (count || 0) > 0;
        }

        const state = firstWeekState({
            apps: allApps,
            signals,
            ownerJoined,
            signPrinted: firstWeekFlag(firstWeekKey('sign', orgId)),
            hidden: firstWeekFlag(firstWeekKey('hidden', orgId))
        });
        if (!state) { box.hidden = true; return; }

        const liveApp = (currentApp && currentApp.is_published) ? currentApp
            : ((allApps || []).find(a => a && a.is_published) || null);
        const draftApp = currentApp || (allApps || [])[0] || null;
        const appLink = liveApp ? `${window.location.origin}/a/${liveApp.slug}` : '';

        const progress = document.getElementById('first-week-progress');
        if (progress) progress.textContent = tr('dashboard.firstWeekProgress', '{done} of {total} done', { done: state.done, total: state.total });

        list.textContent = '';
        for (const item of state.items) {
            const [labelKey, labelFallback, ctaKey, ctaFallback] = FIRST_WEEK_COPY[item.key];
            const li = document.createElement('li');
            li.className = 'first-week-item' + (item.done ? ' is-done' : '');
            li.dataset.step = item.key;

            const check = document.createElement('span');
            check.className = 'first-week-check';
            check.setAttribute('aria-hidden', 'true');
            check.textContent = item.done ? '\u2713' : '';
            const label = document.createElement('span');
            label.className = 'first-week-label';
            label.textContent = tr(labelKey, labelFallback);
            if (item.done) {
                const sr = document.createElement('span');
                sr.className = 'sr-only';
                sr.textContent = ` (${tr('dashboard.firstWeekDone', 'done')})`;
                label.appendChild(sr);
            }
            li.append(check, label);

            if (!item.done) {
                let action = null;
                if (item.needsPublished && !liveApp) {
                    action = document.createElement('span');
                    action.className = 'first-week-wait';
                    action.textContent = tr('dashboard.firstWeekAfterPublish', 'After you publish');
                } else if (item.key === 'publish' && draftApp) {
                    action = document.createElement('a');
                    action.className = 'btn btn-sm btn-primary';
                    action.href = draftPublishUrl(draftApp.id);
                } else if (item.key === 'sign') {
                    action = document.createElement('button');
                    action.type = 'button';
                    action.className = 'btn btn-sm btn-secondary';
                    action.addEventListener('click', () => {
                        if (currentApp?.is_published) printPreviewQR();
                        setFirstWeekFlag(firstWeekKey('sign', orgId));
                        renderFirstWeek(signals);
                    });
                } else if (item.key === 'join') {
                    action = document.createElement('a');
                    action.className = 'btn btn-sm btn-secondary';
                    action.href = `/a/${encodeURIComponent(liveApp.slug)}`;
                    action.target = '_blank';
                    action.rel = 'noopener';
                    // Back from joining: tick it.
                    action.addEventListener('click', () => {
                        window.addEventListener('focus', () => renderFirstWeek(signals), { once: true });
                    });
                } else if (item.key === 'five') {
                    action = document.createElement('button');
                    action.type = 'button';
                    action.className = 'btn btn-sm btn-secondary';
                    action.addEventListener('click', async () => {
                        try {
                            await navigator.clipboard.writeText(appLink);
                            action.textContent = tr('dashboard.firstWeekCopied', 'Link copied');
                        } catch (e) {
                            window.prompt(tr('dashboard.firstWeekFiveCta', 'Copy your link'), appLink);
                        }
                    });
                } else if (item.key === 'winback') {
                    action = document.createElement('a');
                    action.className = 'btn btn-sm btn-secondary';
                    action.href = '/app/automations.html?view=lifecycle';
                }
                if (action) {
                    if (!action.textContent) action.textContent = tr(ctaKey, ctaFallback);
                    li.appendChild(action);
                }
            }
            list.appendChild(li);
        }

        const hide = document.getElementById('first-week-hide');
        if (hide && !hide.dataset.wired) {
            hide.dataset.wired = '1';
            hide.addEventListener('click', () => {
                setFirstWeekFlag(firstWeekKey('hidden', orgId));
                box.hidden = true;
            });
        }
        box.hidden = false;
    } catch (e) {
        console.warn('[Dashboard] first week skipped:', e);
    }
}

// ===== Preview QR Code =====
// RoyaltyQR (qr-sign.js) draws it on a canvas: 288 px, shown at 72 px by dashboard.css, so the
// panel stays sharp. Download saves a 1024 px PNG; Print makes the counter sign.
function previewCheckinUrl() {
    return `${window.location.origin}/a/${currentApp.slug}/checkin`;
}

function generatePreviewQR() {
    if (!currentApp) return;

    const container = document.getElementById('preview-qr-code');
    const section = document.getElementById('preview-qr-section');
    if (!container) return;

    // No library, no QR: hide the block rather than fall back to a third-party image.
    if (typeof RoyaltyQR === 'undefined' || !RoyaltyQR.available()) {
        console.warn('[Dashboard] QR library unavailable; hiding the QR block.');
        if (section) section.style.display = 'none';
        return;
    }
    try {
        container.innerHTML = '';
        container.appendChild(RoyaltyQR.canvas(previewCheckinUrl(), 288));
    } catch (e) {
        console.error('[Dashboard] QR generation failed:', e);
        if (section) section.style.display = 'none';
    }
}

function downloadPreviewQR() {
    if (!currentApp?.is_published || typeof RoyaltyQR === 'undefined' || !RoyaltyQR.available()) return;
    RoyaltyQR.downloadPng(previewCheckinUrl(), `${currentApp.slug || 'app'}-qr-code.png`);
}

function printPreviewQR() {
    if (!currentApp?.is_published || typeof RoyaltyQR === 'undefined' || !RoyaltyQR.available()) return;
    const branding = currentApp.branding || {};
    RoyaltyQR.printSign({
        name: currentApp.name || 'Rewards',
        logoUrl: branding.logo_url,
        color: branding.primary_color,
        qrText: previewCheckinUrl(),
        displayUrl: `${window.location.host}/a/${currentApp.slug}`
    });
}

// ===== Rewards given today (counter_summary, 20261122000003) =====
// Since the owner's local midnight. Runs beside the summary; a failure leaves the "-".
async function loadRewardsGivenToday() {
    const el = document.getElementById('stat-rewards-given-today');
    if (!el || !currentApp) return;
    try {
        const since = new Date();
        since.setHours(0, 0, 0, 0);
        const { data, error } = await supabase.rpc('counter_summary', { p_app_id: currentApp.id, p_since: since.toISOString() });
        if (error || !data?.allowed) return;
        el.textContent = Number(data.given_since || 0).toLocaleString();
    } catch (e) {
        console.warn('Rewards given today failed:', e);
    }
}

// ===== Load Dashboard Summary (org-wide aggregate) =====
async function loadDashboardSummary() {
    if (!currentOrganization) return;
    loadRewardsGivenToday();

    try {
        // Try org-level aggregate RPC first (sums across ALL apps)
        let summary = null;
        const { data: orgSummary, error: orgError } = await supabase
            .rpc('get_org_dashboard_summary', { p_org_id: currentOrganization.id });

        if (!orgError && orgSummary) {
            summary = orgSummary;
        } else {
            // Fallback: try per-app RPC and aggregate client-side
            console.warn('get_org_dashboard_summary not available, trying per-app fallback');
            if (allApps.length > 0) {
                const results = await Promise.all(
                    allApps.map(app => supabase.rpc('get_app_dashboard_summary', { p_app_id: app.id }))
                );
                summary = results.reduce((acc, r) => {
                    if (r.error || !r.data) return acc;
                    const d = r.data;
                    acc.total_members += d.total_members || 0;
                    acc.today_checkins += d.today_checkins || 0;
                    acc.new_this_week += d.new_this_week || 0;
                    acc.points_this_week += d.points_this_week || 0;
                    acc.active_members_30d += d.active_members_30d || 0;
                    acc.total_visits += d.total_visits || 0;
                    acc.referral_count += d.referral_count || 0;
                    // Merge tier distributions
                    if (d.tier_distribution) {
                        for (const [tier, count] of Object.entries(d.tier_distribution)) {
                            acc.tier_distribution[tier] = (acc.tier_distribution[tier] || 0) + count;
                        }
                    }
                    return acc;
                }, { total_members: 0, today_checkins: 0, new_this_week: 0, points_this_week: 0,
                     active_members_30d: 0, total_visits: 0, referral_count: 0, tier_distribution: {} });
            }
        }

        if (!summary) {
            await calculateMetricsManually();
            return;
        }

        // Update metric cards with animated counters
        animateCounter('metric-total-members', summary.total_members || 0);
        animateCounter('metric-today-checkins', summary.today_checkins || 0);
        animateCounter('metric-new-week', summary.new_this_week || 0);
        animateCounter('metric-points-week', summary.points_this_week || 0);

        // Update quick stats
        document.getElementById('stat-active-members').textContent =
            (summary.active_members_30d || 0).toLocaleString();
        document.getElementById('stat-total-visits').textContent =
            (summary.total_visits || 0).toLocaleString();

        const avgVisits = summary.total_members > 0
            ? (summary.total_visits / summary.total_members).toFixed(1)
            : '0';
        document.getElementById('stat-avg-visits').textContent = avgVisits;
        document.getElementById('stat-referrals').textContent =
            (summary.referral_count || 0).toLocaleString();

        // Render tier distribution chart
        if (summary.tier_distribution) {
            renderTierDistributionChart(summary.tier_distribution);
        }

    } catch (error) {
        console.error('Error loading dashboard summary:', error);
        await calculateMetricsManually();
    }
}

// ===== Calculate Metrics Manually (Fallback) =====
async function calculateMetricsManually() {
    if (!currentApp) return;

    try {
        // Count total members
        const { count: totalMembers } = await supabase
            .from('app_members')
            .select('*', { count: 'exact', head: true })
            .eq('app_id', currentApp.id)
            .is('deleted_at', null);

        // Count today's check-ins
        const today = new Date().toISOString().split('T')[0];
        const { count: todayCheckins } = await supabase
            .from('member_visits')
            .select('*', { count: 'exact', head: true })
            .eq('app_id', currentApp.id)
            .gte('visited_at', today);

        // Count new members this week
        const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        const { count: newWeek } = await supabase
            .from('app_members')
            .select('*', { count: 'exact', head: true })
            .eq('app_id', currentApp.id)
            .gte('joined_at', weekAgo)
            .is('deleted_at', null);

        // Update metric cards
        animateCounter('metric-total-members', totalMembers || 0);
        animateCounter('metric-today-checkins', todayCheckins || 0);
        animateCounter('metric-new-week', newWeek || 0);
        animateCounter('metric-points-week', 0); // Can't easily calculate without RPC

        // Get tier distribution
        const { data: tierData } = await supabase
            .from('app_members')
            .select('tier')
            .eq('app_id', currentApp.id)
            .is('deleted_at', null);

        if (tierData) {
            const distribution = tierData.reduce((acc, member) => {
                const tier = member.tier || 'bronze';
                acc[tier] = (acc[tier] || 0) + 1;
                return acc;
            }, {});
            renderTierDistributionChart(distribution);
        }

        // Update quick stats
        document.getElementById('stat-active-members').textContent = '-';
        document.getElementById('stat-total-visits').textContent = '-';
        document.getElementById('stat-avg-visits').textContent = '-';
        document.getElementById('stat-referrals').textContent = '-';

    } catch (error) {
        console.error('Error calculating metrics:', error);
    }
}

// ===== Animate Counter =====
function animateCounter(elementId, targetValue) {
    const element = document.getElementById(elementId);
    if (!element) return;

    const startValue = 0;
    const duration = 1000; // ms
    const startTime = performance.now();

    function updateCounter(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);

        // Ease out cubic
        const easeOut = 1 - Math.pow(1 - progress, 3);
        const currentValue = Math.round(startValue + (targetValue - startValue) * easeOut);

        element.textContent = currentValue.toLocaleString();

        if (progress < 1) {
            requestAnimationFrame(updateCounter);
        }
    }

    requestAnimationFrame(updateCounter);
}

// ===== Load Member Growth Chart =====
async function loadMemberGrowthChart(days) {
    if (!currentApp) return;

    try {
        // Try RPC function first
        const { data: growthData, error } = await supabase
            .rpc('get_member_growth', { p_app_id: currentApp.id, p_days: days });

        if (error) {
            console.warn('get_member_growth not available');
            renderEmptyChart();
            return;
        }

        if (!growthData || growthData.length === 0) {
            renderEmptyChart();
            return;
        }

        renderMemberGrowthChart(growthData);

    } catch (error) {
        console.error('Error loading member growth:', error);
        renderEmptyChart();
    }
}

// ===== Render Member Growth Chart =====
function renderMemberGrowthChart(data) {
    const chartContainer = document.getElementById('member-growth-chart');
    if (!chartContainer) return;

    // Destroy existing chart
    if (memberGrowthChart) {
        memberGrowthChart.destroy();
    }

    const dates = data.map(d => {
        const date = new Date(d.date);
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    });
    const newMembers = data.map(d => parseInt(d.new_members) || 0);
    const cumulative = data.map(d => parseInt(d.cumulative) || 0);

    const options = {
        series: [{
            name: 'Total Members',
            type: 'area',
            data: cumulative
        }, {
            name: 'New Members',
            type: 'bar',
            data: newMembers
        }],
        chart: {
            height: 250,
            type: 'line',
            toolbar: { show: false },
            fontFamily: 'Inter, system-ui, sans-serif',
            animations: {
                enabled: true,
                easing: 'easeinout',
                speed: 800
            }
        },
        colors: ['#7c3aed', '#10b981'],
        fill: {
            type: ['gradient', 'solid'],
            gradient: {
                shadeIntensity: 1,
                opacityFrom: 0.4,
                opacityTo: 0.1,
                stops: [0, 90, 100]
            }
        },
        stroke: {
            width: [3, 0],
            curve: 'smooth'
        },
        plotOptions: {
            bar: {
                borderRadius: 4,
                columnWidth: '50%'
            }
        },
        xaxis: {
            categories: dates,
            labels: {
                style: {
                    colors: '#94a3b8',
                    fontSize: '11px'
                },
                rotate: 0
            },
            axisBorder: { show: false },
            axisTicks: { show: false },
            tickAmount: Math.min(dates.length, 7)
        },
        yaxis: [{
            title: { text: '' },
            labels: {
                style: {
                    colors: '#94a3b8',
                    fontSize: '11px'
                },
                formatter: (val) => Math.round(val).toLocaleString()
            }
        }, {
            opposite: true,
            title: { text: '' },
            labels: {
                style: {
                    colors: '#94a3b8',
                    fontSize: '11px'
                },
                formatter: (val) => Math.round(val).toLocaleString()
            }
        }],
        grid: {
            borderColor: '#e2e8f0',
            strokeDashArray: 4,
            xaxis: { lines: { show: false } }
        },
        legend: {
            position: 'top',
            horizontalAlign: 'right',
            fontSize: '12px',
            markers: { radius: 3 }
        },
        tooltip: {
            shared: true,
            intersect: false,
            y: {
                formatter: (val) => val.toLocaleString()
            }
        }
    };

    memberGrowthChart = new ApexCharts(chartContainer, options);
    memberGrowthChart.render();
}

// ===== Render Empty Chart =====
function renderEmptyChart() {
    const chartContainer = document.getElementById('member-growth-chart');
    if (!chartContainer) return;

    chartContainer.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 250px; color: var(--color-text-muted);">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="opacity: 0.5; margin-bottom: 12px;">
                <path d="M3 3v18h18"/>
                <path d="M18 17l-5-6-4 4-5-6"/>
            </svg>
            <p style="font-size: 14px;">No data yet</p>
            <p style="font-size: 12px; opacity: 0.7;">Member data will appear here once you have signups</p>
        </div>
    `;
}

// ===== Render Tier Distribution Chart =====
function renderTierDistributionChart(distribution) {
    const chartContainer = document.getElementById('tier-distribution-chart');
    const legendContainer = document.getElementById('tier-legend');
    if (!chartContainer) return;

    // Destroy existing chart
    if (tierDistributionChart) {
        tierDistributionChart.destroy();
    }

    const tiers = ['bronze', 'silver', 'gold', 'platinum'];
    const tierColors = {
        bronze: '#cd7f32',
        silver: '#c0c0c0',
        gold: '#ffd700',
        platinum: '#b8b8d1'
    };
    const tierLabels = {
        bronze: 'Bronze',
        silver: 'Silver',
        gold: 'Gold',
        platinum: 'Platinum'
    };

    const values = tiers.map(t => distribution[t] || 0);
    const total = values.reduce((a, b) => a + b, 0);

    if (total === 0) {
        chartContainer.innerHTML = `
            <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 200px; color: var(--color-text-muted);">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="opacity: 0.5; margin-bottom: 8px;">
                    <circle cx="12" cy="12" r="10"/>
                    <path d="M12 6v6l4 2"/>
                </svg>
                <p style="font-size: 13px;">No members yet</p>
            </div>
        `;
        if (legendContainer) legendContainer.innerHTML = '';
        return;
    }

    const options = {
        series: values,
        chart: {
            type: 'donut',
            height: 200,
            fontFamily: 'Inter, system-ui, sans-serif'
        },
        colors: tiers.map(t => tierColors[t]),
        labels: tiers.map(t => tierLabels[t]),
        plotOptions: {
            pie: {
                donut: {
                    size: '65%',
                    labels: {
                        show: true,
                        total: {
                            show: true,
                            label: 'Total',
                            fontSize: '14px',
                            fontWeight: 600,
                            color: '#1e293b',
                            formatter: () => total.toLocaleString()
                        }
                    }
                }
            }
        },
        dataLabels: { enabled: false },
        legend: { show: false },
        stroke: {
            width: 2,
            colors: ['#fff']
        },
        tooltip: {
            y: {
                formatter: (val) => `${val} members (${((val / total) * 100).toFixed(1)}%)`
            }
        }
    };

    tierDistributionChart = new ApexCharts(chartContainer, options);
    tierDistributionChart.render();

    // Render custom legend
    if (legendContainer) {
        legendContainer.innerHTML = tiers.map(tier => {
            const count = distribution[tier] || 0;
            const percent = total > 0 ? ((count / total) * 100).toFixed(0) : 0;
            return `
                <div class="tier-legend-item">
                    <span class="tier-legend-dot ${tier}"></span>
                    <span class="tier-legend-label">${tierLabels[tier]}</span>
                    <span class="tier-legend-count">${count} (${percent}%)</span>
                </div>
            `;
        }).join('');
    }
}

// ===== Load Recent Activity =====
async function loadRecentActivity() {
    if (!currentApp) return;

    const activityList = document.getElementById('activity-list');
    if (!activityList) return;

    try {
        // Try RPC function first
        const { data: activities, error } = await supabase
            .rpc('get_recent_activity', { p_app_id: currentApp.id, p_limit: 10 });

        if (error) {
            console.warn('get_recent_activity not available, fetching manually');
            await loadActivityManually();
            return;
        }

        if (!activities || activities.length === 0) {
            activityList.innerHTML = `
                <div class="activity-empty">
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M12 6v6l4 2"/>
                    </svg>
                    <p>No activity yet</p>
                </div>
            `;
            return;
        }

        renderActivityList(activities);

    } catch (error) {
        console.error('Error loading activity:', error);
        activityList.innerHTML = `<div class="activity-empty"><p>Error loading activity</p></div>`;
    }
}

// ===== Load Activity Manually (Fallback) =====
async function loadActivityManually() {
    const activityList = document.getElementById('activity-list');
    if (!activityList || !currentApp) return;

    try {
        // Get recent members (joins)
        const { data: members } = await supabase
            .from('app_members')
            .select('id, first_name, last_name, joined_at')
            .eq('app_id', currentApp.id)
            .is('deleted_at', null)
            .order('joined_at', { ascending: false })
            .limit(10);

        if (!members || members.length === 0) {
            activityList.innerHTML = `
                <div class="activity-empty">
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M12 6v6l4 2"/>
                    </svg>
                    <p>No activity yet</p>
                </div>
            `;
            return;
        }

        const activities = members.map(m => ({
            event_type: 'join',
            member_name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member',
            description: 'joined the program',
            created_at: m.joined_at
        }));

        renderActivityList(activities);

    } catch (error) {
        console.error('Error loading activity manually:', error);
    }
}

// ===== Render Activity List =====
function renderActivityList(activities) {
    const activityList = document.getElementById('activity-list');
    if (!activityList) return;

    const icons = {
        join: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>',
        visit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
        redeem: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
        referral: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>'
    };

    activityList.innerHTML = activities.map(activity => {
        const timeAgo = getTimeAgo(activity.created_at);
        const icon = icons[activity.event_type] || icons.join;
        const points = activity.points && activity.points > 0
            ? `<span class="activity-points">+${activity.points}</span>`
            : '';

        return `
            <div class="activity-item">
                <div class="activity-icon ${activity.event_type}">
                    ${icon}
                </div>
                <div class="activity-content">
                    <div class="activity-text">
                        <strong>${escapeHtml(activity.member_name || 'Member')}</strong> ${escapeHtml(activity.description || '')}
                    </div>
                    <div class="activity-time">${timeAgo}</div>
                </div>
                ${points}
            </div>
        `;
    }).join('');
}

// ===== Get Time Ago =====
function getTimeAgo(timestamp) {
    const now = new Date();
    const date = new Date(timestamp);
    const seconds = Math.floor((now - date) / 1000);
    const t = dashT;

    if (seconds < 60) return t('dashboard.timeJustNow', 'just now');
    if (seconds < 3600) return t('dashboard.timeMinutesAgo', '{n}m ago').replace('{n}', Math.floor(seconds / 60));
    if (seconds < 86400) return t('dashboard.timeHoursAgo', '{n}h ago').replace('{n}', Math.floor(seconds / 3600));
    if (seconds < 604800) return t('dashboard.timeDaysAgo', '{n}d ago').replace('{n}', Math.floor(seconds / 86400));

    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ===== Setup Chart Period Selector =====
function setupChartPeriodSelector() {
    const buttons = document.querySelectorAll('.period-btn');

    buttons.forEach(btn => {
        btn.addEventListener('click', async () => {
            // Update active state
            buttons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Load chart with new period
            const days = parseInt(btn.dataset.days);
            currentPeriodDays = days;
            await loadMemberGrowthChart(days);
        });
    });
}

// ===== App Switcher =====
function setupAppSwitcher() {
    const switcher = document.getElementById('app-switcher');
    const btn = document.getElementById('app-switcher-btn');
    const menu = document.getElementById('app-switcher-menu');
    const currentName = document.getElementById('app-switcher-current');

    if (!switcher || !btn || !menu) return;

    // Only show if 2+ apps
    if (allApps.length < 2) {
        switcher.style.display = 'none';
        return;
    }

    switcher.style.display = 'block';
    if (currentName && currentApp) {
        currentName.textContent = currentApp.name || 'My App';
    }

    // Populate menu
    menu.innerHTML = allApps.map(app => {
        const isActive = app.id === currentApp?.id;
        const statusLabel = app.is_published
            ? dashT('dashboard.appLive', 'Live')
            : dashT('dashboard.appDraft', 'Draft');
        const statusClass = app.is_published ? 'live' : 'draft';
        return `
            <button class="app-switcher-item ${isActive ? 'active' : ''}" data-app-id="${app.id}">
                <span class="app-switcher-item-name">${escapeHtml(app.name || 'Untitled')}</span>
                <span class="app-status-badge ${statusClass}">${escapeHtml(statusLabel)}</span>
            </button>
        `;
    }).join('');

    // Toggle menu
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.classList.toggle('open');
    });

    // Close menu on click outside
    document.addEventListener('click', () => {
        menu.classList.remove('open');
    });

    // Handle item clicks
    menu.addEventListener('click', async (e) => {
        const item = e.target.closest('.app-switcher-item');
        if (!item) return;
        const appId = item.dataset.appId;
        if (appId && appId !== currentApp?.id) {
            await switchToApp(appId);
        }
        menu.classList.remove('open');
    });
}

async function switchToApp(appId) {
    const newApp = allApps.find(a => a.id === appId);
    if (!newApp) return;

    currentApp = newApp;

    // Update switcher UI
    const currentName = document.getElementById('app-switcher-current');
    if (currentName) currentName.textContent = currentApp.name || 'My App';

    // Update active states in menu
    document.querySelectorAll('.app-switcher-item').forEach(item => {
        item.classList.toggle('active', item.dataset.appId === appId);
    });

    // Reload per-app data (charts, activity, preview)
    await Promise.all([
        loadMemberGrowthChart(currentPeriodDays),
        loadRecentActivity()
    ]);

    // Update preview panel content
    updatePreviewContent();
}

// ===== Refresh Dashboard =====
async function refreshDashboard() {
    const refreshBtn = document.getElementById('refresh-dashboard-btn');
    if (refreshBtn) {
        refreshBtn.disabled = true;
        refreshBtn.innerHTML = `
            <div class="loading-spinner small" style="width: 18px; height: 18px; border-width: 2px;"></div>
            <span>Refreshing...</span>
        `;
    }

    try {
        await Promise.all([
            loadDashboardSummary(),
            loadMemberGrowthChart(currentPeriodDays),
            loadRecentActivity()
        ]);

        // Restore preview panel (hard refresh behavior)
        localStorage.removeItem('previewHidden');
        const previewCol = document.getElementById('dashboard-preview-col');
        const toggleBtn = document.getElementById('preview-toggle-btn');
        const grid = document.getElementById('dashboard-with-preview');
        if (previewCol) {
            previewCol.style.display = 'flex';
            previewCol.classList.add('open');
        }
        if (grid) grid.style.gridTemplateColumns = '';
        if (toggleBtn) toggleBtn.style.display = 'none';
        updatePreviewContent();
    } catch (error) {
        console.error('Error refreshing dashboard:', error);
    } finally {
        if (refreshBtn) {
            refreshBtn.disabled = false;
            refreshBtn.innerHTML = `
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M21 12a9 9 0 0 1-9 9m9-9a9 9 0 0 0-9-9m9 9H3m9 9a9 9 0 0 1-9-9m9 9c1.66 0 3-4.03 3-9s-1.34-9-3-9m0 18c-1.66 0-3-4.03-3-9s1.34-9 3-9"/>
                </svg>
                <span data-i18n="dashboard.refresh">Refresh</span>
            `;
        }
    }
}

// ===== Calculate Usage Manually (fallback) =====
async function calculateUsageManually() {
    if (!currentOrganization) return;

    try {
        // Count members across all apps for this organization
        let membersCount = 0;
        const { data: apps } = await supabase
            .from('customer_apps')
            .select('id')
            .eq('organization_id', currentOrganization.id)
            .is('deleted_at', null);

        if (apps && apps.length > 0) {
            const appIds = apps.map(a => a.id);
            const { count } = await supabase
                .from('app_members')
                .select('*', { count: 'exact', head: true })
                .in('app_id', appIds)
                .is('deleted_at', null);
            membersCount = count || 0;
        }

        // Count AI analyses used this month
        let aiAnalysesUsed = 0;
        const startOfMonth = new Date();
        startOfMonth.setDate(1);
        startOfMonth.setHours(0, 0, 0, 0);

        const { count: aiCount } = await supabase
            .from('ai_recommendations')
            .select('*', { count: 'exact', head: true })
            .eq('organization_id', currentOrganization.id)
            .gte('created_at', startOfMonth.toISOString());

        aiAnalysesUsed = aiCount || 0;

        // Legacy counts for backwards compatibility
        const { count: customersCount } = await supabase
            .from('customers')
            .select('*', { count: 'exact', head: true })
            .eq('organization_id', currentOrganization.id)
            .is('deleted_at', null);

        currentUsage = {
            members_count: membersCount,
            customers_count: customersCount || 0,
            ai_analyses_used: aiAnalysesUsed
        };

        renderUsageDashboard();
    } catch (error) {
        console.error('Error calculating usage:', error);
    }
}

// ===== Render Usage Dashboard =====
function renderUsageDashboard() {
    const usageSection = document.getElementById('usage-section');
    const usageMetrics = document.getElementById('usage-metrics');
    const planName = document.getElementById('usage-plan-name');
    const planBadge = document.getElementById('usage-plan-badge');
    const redeemBtn = document.getElementById('redeem-code-btn');
    const upgradeBtn = document.getElementById('upgrade-btn');
    const usageFooter = document.getElementById('usage-footer');

    if (!usageSection || !currentUsage || !orgLimits) return;

    // Show the section
    usageSection.style.display = 'block';

    // Set plan name and badge
    planName.textContent = orgLimits.name || 'Free';

    if (orgLimits.badge) {
        planBadge.textContent = orgLimits.badge;
        planBadge.style.display = 'inline-block';
    }

    // Show redeem button for free users or AppSumo users who can stack
    if (currentOrganization.plan_type === 'free' ||
        (currentOrganization.plan_type === 'appsumo_lifetime' && currentOrganization.appsumo_tier < 3)) {
        redeemBtn.style.display = 'inline-flex';
    }

    // Hide upgrade button for max tier AppSumo or enterprise
    if (currentOrganization.plan_type === 'appsumo_lifetime' && currentOrganization.appsumo_tier === 3) {
        upgradeBtn.textContent = 'Stack Code';
        upgradeBtn.href = '/app/redeem.html';
    } else if (currentOrganization.subscription_tier === 'enterprise') {
        upgradeBtn.style.display = 'none';
    }

    // Render metrics based on new Royalty pricing model
    const metrics = [];

    // Members metric (always shown)
    metrics.push({
        key: 'members',
        label: 'Members',
        used: currentUsage.members_count || currentUsage.customers_count || 0,
        limit: orgLimits.members,
        icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>'
    });

    // Intelligence metric (only shown if user has access to intelligence)
    if (orgLimits.intelligence_monthly !== 0) {
        metrics.push({
            key: 'intelligence',
            label: 'AI Insights',
            used: currentUsage.ai_analyses_used || 0,
            limit: orgLimits.intelligence_monthly,
            icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a10 10 0 1 0 10 10H12V2z"/><path d="M12 2a10 10 0 0 1 10 10"/><circle cx="12" cy="12" r="3"/></svg>',
            resets: true
        });
    }

    usageMetrics.innerHTML = metrics.map(m => {
        const isUnlimited = m.limit === -1;
        const percent = isUnlimited ? 0 : Math.min(Math.round((m.used / m.limit) * 100), 100);
        const status = getUsageStatusClass(percent);

        return `
            <div class="usage-metric ${isUnlimited ? 'unlimited' : ''}">
                <div class="usage-metric-header">
                    <div class="usage-metric-label">
                        ${m.icon}
                        ${m.label}
                    </div>
                    ${m.resets ? '<span class="usage-metric-value">This month</span>' : ''}
                </div>
                ${!isUnlimited ? `
                    <div class="usage-metric-bar">
                        <div class="usage-metric-fill ${status}" style="width: ${percent}%"></div>
                    </div>
                ` : ''}
                <div class="usage-metric-numbers">
                    <span class="usage-metric-used">${(m.used ?? 0).toLocaleString()}</span>
                    <span class="usage-metric-limit">/ ${isUnlimited ? 'Unlimited' : (m.limit ?? 0).toLocaleString()}</span>
                </div>
            </div>
        `;
    }).join('');

    // Show footer with reset date
    usageFooter.style.display = 'flex';
    const resetDate = document.getElementById('reset-date');
    const nextMonth = new Date();
    nextMonth.setMonth(nextMonth.getMonth() + 1);
    nextMonth.setDate(1);
    resetDate.textContent = nextMonth.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getUsageStatusClass(percent) {
    if (percent >= 100) return 'critical';
    if (percent >= 80) return 'warning';
    if (percent >= 50) return 'moderate';
    return 'healthy';
}

// Use shared utilities for loadUserInfo and getInitials
// See: /app/utils.js

// ===== Load Projects =====
async function loadProjects() {
    const loading = document.getElementById('loading');
    const projectsGrid = document.getElementById('projects-grid');
    const emptyState = document.getElementById('empty-state');
    const projectsSection = document.querySelector('.projects-section');

    // Hide projects section for non-admin, non-advanced users (loyalty-only launch)
    const showProjects = (typeof isAdmin === 'function' && isAdmin()) || localStorage.getItem('advancedMode') === 'true';
    if (!showProjects && projectsSection) {
        projectsSection.style.display = 'none';
        return;
    }

    if (!currentOrganization) {
        loading.innerHTML = '<p style="color: var(--color-error);">No organization found. Please contact support.</p>';
        return;
    }

    try {
        const { data: projects, error } = await supabase
            .from('projects')
            .select(`
                *,
                automations(count)
            `)
            .eq('organization_id', currentOrganization.id)
            .is('deleted_at', null)  // Exclude soft-deleted projects
            .order('updated_at', { ascending: false });

        if (error) throw error;

        loading.style.display = 'none';

        if (!projects || projects.length === 0) {
            emptyState.style.display = 'block';
            return;
        }

        projectsGrid.style.display = 'grid';
        renderProjects(projects);

    } catch (error) {
        console.error('Error loading projects:', error);
        loading.innerHTML = '<p style="color: var(--color-error);">Error loading projects. Please refresh.</p>';
    }
}

function renderProjects(projects) {
    const projectsGrid = document.getElementById('projects-grid');

    const projectCards = projects.map(project => {
        const automationCount = project.automations?.[0]?.count || 0;
        const createdDate = new Date(project.created_at).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric'
        });

        return `
            <div class="project-card" data-project-id="${project.id}">
                <div class="project-card-header">
                    <div class="project-icon">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                            <rect x="3" y="3" width="18" height="18" rx="2" stroke="currentColor" stroke-width="2"/>
                            <path d="M8 10H16M8 14H12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                        </svg>
                    </div>
                    ${project.industry ? `<span class="project-industry">${escapeHtml(project.industry)}</span>` : ''}
                </div>
                <h3 class="project-name">${escapeHtml(project.name)}</h3>
                <p class="project-description">${escapeHtml(project.description || 'No description')}</p>
                <div class="project-meta">
                    <span class="project-meta-item">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                            <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/>
                            <path d="M8 5V8L10 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
                        </svg>
                        ${createdDate}
                    </span>
                    <span class="project-meta-item">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                            <path d="M3 8L7 12L13 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                        </svg>
                        ${automationCount} automation${automationCount !== 1 ? 's' : ''}
                    </span>
                </div>
            </div>
        `;
    }).join('');

    // Add create project card at the end
    const createCard = `
        <div class="create-project-card" id="create-project-card">
            <div class="create-project-icon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                    <path d="M12 5V19M5 12H19" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                </svg>
            </div>
            <span>Create New Project</span>
        </div>
    `;

    projectsGrid.innerHTML = projectCards + createCard;

    // Use event delegation instead of per-element listeners (optimized)
    AppUtils.delegate(projectsGrid, 'click', '.project-card[data-project-id]', (event, card) => {
        const projectId = card.dataset.projectId;
        if (projectId) {
            window.location.href = `/app/project.html#${projectId}`;
        }
    });

    AppUtils.delegate(projectsGrid, 'click', '.create-project-card', () => {
        openCreateModal();
    });
}

// ===== Event Listeners =====
function setupEventListeners() {
    // User menu and logout are now handled by sidebar.js

    // Refresh dashboard button
    const refreshBtn = document.getElementById('refresh-dashboard-btn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', refreshDashboard);
    }

    // New project buttons (admin only)
    const newProjectBtn = document.getElementById('new-project-btn');
    if (newProjectBtn) {
        newProjectBtn.addEventListener('click', openCreateModal);
    }
    document.getElementById('empty-new-project-btn')?.addEventListener('click', openCreateModal);

    // Modal controls
    document.getElementById('modal-close').addEventListener('click', closeCreateModal);
    document.getElementById('modal-cancel').addEventListener('click', closeCreateModal);

    // Close modal on overlay click
    document.getElementById('create-project-modal').addEventListener('click', (e) => {
        if (e.target.classList.contains('modal-overlay')) {
            closeCreateModal();
        }
    });

    // Create project form
    document.getElementById('create-project-form').addEventListener('submit', handleCreateProject);

    // Escape key to close modal
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeCreateModal();
        }
    });
}

// ===== Modal Functions =====
function openCreateModal() {
    document.getElementById('create-project-modal').classList.add('active');
    document.getElementById('project-name').focus();
}

function closeCreateModal() {
    document.getElementById('create-project-modal').classList.remove('active');
    document.getElementById('create-project-form').reset();
}

// ===== Create Project =====
async function handleCreateProject(e) {
    e.preventDefault();

    // Prevent double-submit
    if (isSubmitting) return;
    isSubmitting = true;

    const createBtn = document.getElementById('create-btn');
    const originalText = createBtn.textContent;

    // No plan limits projects (PLAN_LIMITS has no 'projects' key): the old check here could never
    // fire, and its upgrade modal had no other caller. Both removed 2026-11-30.

    createBtn.disabled = true;
    createBtn.textContent = 'Creating...';

    const name = document.getElementById('project-name').value.trim();
    const description = document.getElementById('project-description').value.trim();
    const industry = document.getElementById('project-industry').value;

    try {
        const { data, error } = await supabase
            .from('projects')
            .insert([{
                organization_id: currentOrganization.id,
                created_by: currentUser.id,
                name,
                description,
                industry: industry || null,
                settings: {}
            }])
            .select()
            .single();

        if (error) throw error;

        // Log the creation
        AuditLog.logProjectCreate(currentOrganization.id, data);

        // Update local usage count
        if (currentUsage) {
            currentUsage.projects_count = (currentUsage.projects_count || 0) + 1;
            renderUsageDashboard();
        }

        // Celebrate!
        celebrate();
        createBtn.textContent = 'Created!';
        createBtn.classList.add('btn-success');

        // Redirect to the new project after brief celebration
        setTimeout(() => {
            window.location.href = `/app/project.html#${data.id}`;
        }, 800);

    } catch (error) {
        console.error('Error creating project:', error);
        showToast('Error creating project', 'error');
        createBtn.disabled = false;
        createBtn.textContent = originalText;
        isSubmitting = false;  // Reset guard on error
    }
}

// ===== Utility Functions =====
// Use shared utilities
const escapeHtml = AppUtils.escapeHtml;

// Initialize on page load
document.addEventListener('DOMContentLoaded', initDashboard);
