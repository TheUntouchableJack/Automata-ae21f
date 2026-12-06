// ===== Super Admin Panel =====
let currentUser = null;
let organizations = [];
let allOrganizations = []; // unfiltered
let users = [];
let allUsers = []; // unfiltered
let apps = [];
let allApps = []; // unfiltered
let currentTab = 'growth';
let orgPage = 1;
let userPage = 1;
let appPage = 1;
const PAGE_SIZE = 50;
let planOverrideOrgId = null;

// ===== Initialization =====
async function initAdmin() {
    currentUser = await requireAuth();
    if (!currentUser) return;

    // Verify admin status (client-side guard)
    const userInfo = await AppUtils.loadUserInfo(currentUser.id, currentUser.email);
    if (!userInfo.profile?.is_admin) {
        window.location.href = '/app/dashboard.html';
        return;
    }

    // Initialize sidebar
    if (typeof AppSidebar !== 'undefined') {
        AppSidebar.init({
            name: userInfo.fullName,
            email: currentUser.email,
            organization: { name: 'Super Admin' },
            isAdmin: true
        });
    }

    // Setup event listeners
    setupEventListeners();

    // Growth opens first; the Orgs list loads alongside it (its stats and the
    // detail / plan modals read allOrganizations).
    if (typeof AdminGrowth !== 'undefined') AdminGrowth.init();
    await loadOrganizations();

    // ?org=<id> (the sign-up alert's "Open in Super Admin"): that org's detail, on the Orgs tab.
    const linkedOrg = new URLSearchParams(window.location.search).get('org') || '';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkedOrg)
        && allOrganizations.some(org => org.id === linkedOrg)) {
        await switchTab('orgs');
        openOrgDetail(linkedOrg);
    }
}

// ===== Load Organizations =====
async function loadOrganizations() {
    const loading = document.getElementById('orgs-loading');
    const container = document.getElementById('orgs-container');
    const emptyState = document.getElementById('orgs-empty-state');

    try {
        const { data, error } = await supabase.rpc('admin_get_all_organizations');
        if (error) throw error;

        allOrganizations = data || [];
        applyOrgFilters();
        loading.style.display = 'none';

    } catch (error) {
        console.error('Error loading organizations:', error);
        loading.innerHTML = '<p style="color: var(--color-error);">Error loading organizations. Are you an admin?</p>';
    }
}

function applyOrgFilters() {
    const search = (document.getElementById('org-search-input')?.value || '').trim().toLowerCase();
    const planFilter = document.getElementById('plan-filter')?.value || '';

    let filtered = allOrganizations;

    if (search) {
        filtered = filtered.filter(org =>
            (org.name || '').toLowerCase().includes(search) ||
            (org.owner_email || '').toLowerCase().includes(search) ||
            (org.owner_name || '').toLowerCase().includes(search)
        );
    }

    if (planFilter === 'internal') {
        filtered = filtered.filter(org => org.is_internal);
    } else if (planFilter) {
        filtered = filtered.filter(org => orgTierKey(org) === planFilter);
    }

    organizations = filtered;
    orgPage = 1;

    const container = document.getElementById('orgs-container');
    const emptyState = document.getElementById('orgs-empty-state');

    if (organizations.length === 0) {
        container.style.display = 'none';
        emptyState.style.display = 'block';
    } else {
        container.style.display = 'block';
        emptyState.style.display = 'none';
        renderOrganizations();
        updateOrgPagination();
    }

    updateOrgStats();
}

// free | starter | growth | scale | legacy (pro, max, AppSumo, anything older)
function orgTierKey(org) {
    if (org.plan_type === 'subscription') {
        return ['starter', 'growth', 'scale'].includes(org.subscription_tier) ? org.subscription_tier : 'legacy';
    }
    if (org.plan_type === 'appsumo_lifetime') return 'legacy';
    return 'free';
}

// Counts leave out internal (Royalty's own and test) orgs, which get their own number.
function updateOrgStats() {
    const real = allOrganizations.filter(o => !o.is_internal);
    const count = (key) => real.filter(o => orgTierKey(o) === key).length;
    document.getElementById('stat-total-orgs').textContent = real.length;
    document.getElementById('stat-free-orgs').textContent = count('free');
    document.getElementById('stat-starter-orgs').textContent = count('starter');
    document.getElementById('stat-growth-orgs').textContent = count('growth');
    document.getElementById('stat-scale-orgs').textContent = count('scale');
    document.getElementById('stat-legacy-orgs').textContent = count('legacy');
    document.getElementById('stat-internal-orgs').textContent = allOrganizations.length - real.length;
}

function renderOrganizations() {
    const tbody = document.getElementById('orgs-table-body');
    const start = (orgPage - 1) * PAGE_SIZE;
    const pageOrgs = organizations.slice(start, start + PAGE_SIZE);

    tbody.innerHTML = pageOrgs.map(org => {
        const initial = (org.name || '?').charAt(0).toUpperCase();
        const planBadge = getPlanBadge(org);
        const createdDate = formatRelativeDate(org.created_at);
        const lastActive = org.last_activity ? formatRelativeDate(org.last_activity) : 'Never';
        const hasOverride = org.plan_limits_override && Object.keys(org.plan_limits_override).length > 0;

        return `
            <tr data-org-id="${org.id}" onclick="openOrgDetail('${org.id}')">
                <td>
                    <div class="org-name-cell">
                        <div class="org-avatar">${initial}</div>
                        <span class="org-name-text">${escapeHtml(org.name || 'Unnamed')}</span>
                        ${org.is_internal ? '<span class="plan-badge internal" title="Left out of the Growth numbers">Internal</span>' : ''}
                    </div>
                </td>
                <td>
                    <span class="text-muted">${escapeHtml(org.owner_email || '-')}</span>
                </td>
                <td>
                    <span class="plan-badge ${planBadge.className}${hasOverride ? ' has-override' : ''}">${planBadge.label}</span>
                </td>
                <td>${org.member_count || 0}</td>
                <td>${org.customer_count || 0}</td>
                <td><span class="text-muted">${createdDate}</span></td>
                <td><span class="text-muted">${lastActive}</span></td>
                <td>
                    <div class="row-actions" onclick="event.stopPropagation()">
                        <button class="action-btn view-as" onclick="viewAsOrg('${org.id}', '${escapeHtml(org.name)}')" title="View as this org">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
                                <circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.5"/>
                            </svg>
                        </button>
                        <button class="action-btn" onclick="openPlanOverride('${org.id}')" title="Edit plan">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                <path d="M11.5 2.5L13.5 4.5L5 13H3V11L11.5 2.5Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                        </button>
                        <button class="action-btn${org.is_internal ? ' active' : ''}" onclick="toggleOrgInternal('${org.id}')"
                            title="${org.is_internal ? 'Internal: click to count it in Growth again' : 'Mark as internal (left out of Growth)'}"
                            aria-label="${org.is_internal ? 'Unmark internal' : 'Mark as internal'}" aria-pressed="${org.is_internal ? 'true' : 'false'}">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                <path d="M3 14V2.5M3 2.5h8.5l-1.5 3 1.5 3H3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"${org.is_internal ? ' fill="currentColor" fill-opacity="0.25"' : ''}/>
                            </svg>
                        </button>
                        <button class="action-btn danger" onclick="confirmDeleteOrg('${org.id}')" title="Delete org">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                <path d="M3 4H13M6 4V3C6 2.44772 6.44772 2 7 2H9C9.55228 2 10 2.44772 10 3V4M12 4V13C12 13.5523 11.5523 14 11 14H5C4.44772 14 4 13.5523 4 13V4H12Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function updateOrgPagination() {
    const pagination = document.getElementById('orgs-pagination');
    const totalPages = Math.ceil(organizations.length / PAGE_SIZE);

    if (totalPages <= 1) {
        pagination.style.display = 'none';
        return;
    }

    pagination.style.display = 'flex';
    document.getElementById('orgs-pagination-info').textContent = `Page ${orgPage} of ${totalPages}`;
    document.getElementById('orgs-prev-page').disabled = orgPage === 1;
    document.getElementById('orgs-next-page').disabled = orgPage === totalPages;
}

// ===== Load Users =====
async function loadUsers() {
    const loading = document.getElementById('users-loading');
    const container = document.getElementById('users-container');

    try {
        const { data, error } = await supabase.rpc('admin_get_all_users');
        if (error) throw error;

        allUsers = data || [];
        applyUserFilters();
        loading.style.display = 'none';

    } catch (error) {
        console.error('Error loading users:', error);
        loading.innerHTML = '<p style="color: var(--color-error);">Error loading users.</p>';
    }
}

function applyUserFilters() {
    const search = (document.getElementById('user-search-input')?.value || '').trim().toLowerCase();

    let filtered = allUsers;

    if (search) {
        filtered = filtered.filter(user =>
            (user.email || '').toLowerCase().includes(search) ||
            (user.first_name || '').toLowerCase().includes(search) ||
            (user.last_name || '').toLowerCase().includes(search)
        );
    }

    users = filtered;
    userPage = 1;

    const container = document.getElementById('users-container');
    if (users.length === 0) {
        container.style.display = 'none';
    } else {
        container.style.display = 'block';
        renderUsers();
        updateUserPagination();
    }

    updateUserStats();
}

function updateUserStats() {
    document.getElementById('stat-total-users').textContent = allUsers.length;
    document.getElementById('stat-admin-users').textContent = allUsers.filter(u => u.is_admin).length;
}

function renderUsers() {
    const tbody = document.getElementById('users-table-body');
    const start = (userPage - 1) * PAGE_SIZE;
    const pageUsers = users.slice(start, start + PAGE_SIZE);

    tbody.innerHTML = pageUsers.map(user => {
        const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Unknown';
        const initials = AppUtils.getInitials(user.first_name, user.last_name);
        const joinedDate = formatRelativeDate(user.created_at);
        const orgs = user.orgs || [];

        return `
            <tr>
                <td>
                    <div class="user-name-cell">
                        <div class="user-avatar">${initials}</div>
                        <span>${escapeHtml(name)}</span>
                    </div>
                </td>
                <td><span class="text-muted">${escapeHtml(user.email || '-')}</span></td>
                <td>
                    ${user.is_admin ? '<span class="role-badge admin">Admin</span>' : '<span class="role-badge member">User</span>'}
                </td>
                <td>
                    <div class="user-orgs-list">
                        ${orgs.map(org => `
                            <span class="user-org-chip">
                                ${escapeHtml(org.org_name)}
                                <span class="org-role">${org.role}</span>
                            </span>
                        `).join('')}
                        ${orgs.length === 0 ? '<span class="text-muted">None</span>' : ''}
                    </div>
                </td>
                <td><span class="text-muted">${joinedDate}</span></td>
                <td>
                    <div class="row-actions" style="opacity: 1;">
                        <button class="action-btn" onclick="resetPassword('${user.id}', '${escapeHtml(user.email)}')" title="Reset password">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/>
                                <path d="M5 7V5a3 3 0 0 1 6 0v2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
                            </svg>
                        </button>
                        ${orgs.length > 0 ? `
                            <button class="action-btn danger" onclick="showRemoveUserOptions('${user.id}', '${escapeHtml(name)}')" title="Remove from org">
                                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                    <path d="M10 8H14M1 13c0-2.21 2.24-4 5-4s5 1.79 5 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
                                    <circle cx="6" cy="5" r="2.5" stroke="currentColor" stroke-width="1.5"/>
                                </svg>
                            </button>
                        ` : ''}
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function updateUserPagination() {
    const pagination = document.getElementById('users-pagination');
    const totalPages = Math.ceil(users.length / PAGE_SIZE);

    if (totalPages <= 1) {
        pagination.style.display = 'none';
        return;
    }

    pagination.style.display = 'flex';
    document.getElementById('users-pagination-info').textContent = `Page ${userPage} of ${totalPages}`;
    document.getElementById('users-prev-page').disabled = userPage === 1;
    document.getElementById('users-next-page').disabled = userPage === totalPages;
}

// ===== Load Apps =====
async function loadApps() {
    const loading = document.getElementById('apps-loading');

    try {
        const { data, error } = await supabase.rpc('admin_get_all_apps');
        if (error) throw error;

        allApps = data || [];
        applyAppFilters();
        loading.style.display = 'none';

    } catch (error) {
        console.error('Error loading apps:', error);
        loading.innerHTML = '<p style="color: var(--color-error);">Error loading apps. Are you an admin?</p>';
    }
}

function applyAppFilters() {
    const search = (document.getElementById('app-search-input')?.value || '').trim().toLowerCase();
    const typeFilter = document.getElementById('app-type-filter')?.value || '';

    let filtered = allApps;

    if (search) {
        filtered = filtered.filter(app =>
            (app.name || '').toLowerCase().includes(search) ||
            (app.slug || '').toLowerCase().includes(search) ||
            (app.org_name || '').toLowerCase().includes(search) ||
            (app.org_slug || '').toLowerCase().includes(search)
        );
    }

    if (typeFilter) {
        filtered = filtered.filter(app => app.app_type === typeFilter);
    }

    apps = filtered;
    appPage = 1;

    const container = document.getElementById('apps-container');
    const emptyState = document.getElementById('apps-empty-state');

    if (apps.length === 0) {
        container.style.display = 'none';
        emptyState.style.display = 'block';
    } else {
        container.style.display = 'block';
        emptyState.style.display = 'none';
        renderApps();
        updateAppPagination();
    }

    updateAppStats();
}

function updateAppStats() {
    document.getElementById('stat-total-apps').textContent = allApps.length;
    document.getElementById('stat-published-apps').textContent = allApps.filter(a => a.is_published).length;
    document.getElementById('stat-social-apps').textContent = allApps.filter(a => a.app_type === 'social').length;
}

function renderApps() {
    const tbody = document.getElementById('apps-table-body');
    const start = (appPage - 1) * PAGE_SIZE;
    const pageApps = apps.slice(start, start + PAGE_SIZE);

    tbody.innerHTML = pageApps.map(app => {
        const initial = (app.name || '?').charAt(0).toUpperCase();
        const createdDate = formatRelativeDate(app.created_at);
        const statusBadge = app.is_published
            ? '<span class="plan-badge pro">Published</span>'
            : (app.is_active ? '<span class="plan-badge free">Draft</span>' : '<span class="plan-badge">Inactive</span>');
        const orgName = escapeHtml(app.org_name || 'Unknown');
        const orgArg = orgName.replace(/'/g, "\\'");

        return `
            <tr data-app-id="${app.id}">
                <td>
                    <div class="org-name-cell">
                        <div class="org-avatar">${initial}</div>
                        <span class="org-name-text">${escapeHtml(app.name || 'Unnamed')}</span>
                    </div>
                </td>
                <td><span class="text-muted">${orgName}</span></td>
                <td><span class="text-muted">${escapeHtml(app.app_type || '-')}</span></td>
                <td>${statusBadge}</td>
                <td><span class="text-muted">${createdDate}</span></td>
                <td>
                    <div class="row-actions" style="opacity: 1;">
                        <button class="action-btn view-as" onclick="openAppAsOrg('${app.id}', '${app.organization_id}', '${orgArg}')" title="Open in App Builder (as this org)">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                <path d="M11.5 2.5L13.5 4.5L5 13H3V11L11.5 2.5Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                        </button>
                        ${app.is_published ? `
                            <a class="action-btn" href="/a/${escapeHtml(app.slug)}${app.app_type === 'social' ? '/social' : ''}" target="_blank" rel="noopener" title="View live app">
                                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                    <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
                                    <circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.5"/>
                                </svg>
                            </a>
                        ` : ''}
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function updateAppPagination() {
    const pagination = document.getElementById('apps-pagination');
    const totalPages = Math.ceil(apps.length / PAGE_SIZE);

    if (totalPages <= 1) {
        pagination.style.display = 'none';
        return;
    }

    pagination.style.display = 'flex';
    document.getElementById('apps-pagination-info').textContent = `Page ${appPage} of ${totalPages}`;
    document.getElementById('apps-prev-page').disabled = appPage === 1;
    document.getElementById('apps-next-page').disabled = appPage === totalPages;
}

// ===== Open an org's app in the App Builder via impersonation =====
async function openAppAsOrg(appId, orgId, orgName) {
    if (!confirm(`Open this app as "${orgName}"? You'll manage it from their perspective.`)) return;

    try {
        const { data, error } = await supabase.rpc('admin_start_impersonation', { p_org_id: orgId });
        if (error) throw error;

        // Store in sessionStorage for the impersonation check in utils.js
        sessionStorage.setItem('adminViewAsOrg', JSON.stringify({
            orgId: orgId,
            orgName: orgName
        }));

        // Redirect straight into the App Builder for this app
        window.location.href = `/app/app-builder.html?id=${appId}`;

    } catch (error) {
        console.error('Error opening app as org:', error);
        showToast('Error opening app', 'error');
    }
}

// ===== Plan Badge Helper =====
function getPlanBadge(org) {
    if (org.plan_type === 'subscription') {
        const tier = org.subscription_tier;
        if (tier === 'starter') return { className: 'pro', label: 'Starter' };
        if (tier === 'growth') return { className: 'pro', label: 'Growth' };
        if (tier === 'scale') return { className: 'max', label: 'Scale' };
        if (tier === 'max') return { className: 'max', label: 'Max (legacy)' };
        return { className: 'pro', label: 'Pro (legacy)' };
    }
    if (org.plan_type === 'appsumo_lifetime') {
        return { className: 'appsumo', label: `AppSumo T${org.appsumo_tier || 1}` };
    }
    return { className: 'free', label: 'Free' };
}

// ===== Org Detail Modal =====
async function openOrgDetail(orgId) {
    const modal = document.getElementById('org-detail-modal');
    const body = document.getElementById('org-detail-body');
    const title = document.getElementById('org-detail-title');

    body.innerHTML = '<div class="loading-container"><div class="loading-spinner"></div></div>';
    modal.classList.add('active');

    try {
        const { data, error } = await supabase.rpc('admin_get_organization_detail', { p_org_id: orgId });
        if (error) throw error;

        const org = data.organization;
        const members = data.members || [];
        const apps = data.customer_apps || [];
        const audit = data.recent_audit || [];
        const usage = data.usage || {};

        title.textContent = org.name || 'Organization';

        const planBadge = getPlanBadge(org);
        const hasOverride = org.plan_limits_override && Object.keys(org.plan_limits_override).length > 0;

        body.innerHTML = `
            <div class="org-detail-grid">
                <div class="org-detail-item">
                    <div class="detail-label">Plan</div>
                    <div class="detail-value">
                        <span class="plan-badge ${planBadge.className}${hasOverride ? ' has-override' : ''}">${planBadge.label}</span>
                        ${hasOverride ? '<span class="text-muted" style="margin-left: 8px;">(has overrides)</span>' : ''}
                    </div>
                </div>
                <div class="org-detail-item">
                    <div class="detail-label">Created</div>
                    <div class="detail-value">${new Date(org.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</div>
                </div>
                <div class="org-detail-item">
                    <div class="detail-label">Customers</div>
                    <div class="detail-value">${(usage.customers || 0).toLocaleString()}</div>
                </div>
                <div class="org-detail-item">
                    <div class="detail-label">Automations</div>
                    <div class="detail-value">${(usage.automations || 0).toLocaleString()}</div>
                </div>
                <div class="org-detail-item">
                    <div class="detail-label">Knowledge Facts</div>
                    <div class="detail-value">${(usage.knowledge_facts || 0).toLocaleString()}</div>
                </div>
                <div class="org-detail-item">
                    <div class="detail-label">Stripe Customer</div>
                    <div class="detail-value">${escapeHtml(org.stripe_customer_id || 'None')}</div>
                </div>
            </div>

            ${hasOverride ? `
                <div class="detail-section">
                    <div class="detail-section-title">Plan Overrides</div>
                    <pre style="font-size: 12px; background: var(--color-bg-secondary); padding: 12px; border-radius: var(--radius-md); overflow-x: auto;">${JSON.stringify(org.plan_limits_override, null, 2)}</pre>
                </div>
            ` : ''}

            <div class="detail-section">
                <div class="detail-section-title">Team Members (${members.length})</div>
                <div class="detail-members-list">
                    ${members.map(m => `
                        <div class="detail-member-row">
                            <div class="detail-member-info">
                                <span class="detail-member-name">${escapeHtml(m.first_name || '')} ${escapeHtml(m.last_name || '')}</span>
                                <span class="detail-member-email">${escapeHtml(m.email)}</span>
                            </div>
                            <span class="role-badge ${m.role}">${m.role}</span>
                        </div>
                    `).join('')}
                    ${members.length === 0 ? '<p class="text-muted">No team members</p>' : ''}
                </div>
            </div>

            ${apps.length > 0 ? `
                <div class="detail-section">
                    <div class="detail-section-title">Customer Apps (${apps.length})</div>
                    <div class="detail-members-list">
                        ${apps.map(app => `
                            <div class="detail-member-row">
                                <span class="detail-member-name">${escapeHtml(app.name)}</span>
                                <span class="text-muted">${formatRelativeDate(app.created_at)}</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            ` : ''}

            ${audit.length > 0 ? `
                <div class="detail-section">
                    <div class="detail-section-title">Recent Activity</div>
                    <div class="detail-audit-list">
                        ${audit.map(a => `
                            <div class="detail-audit-row">
                                <div>
                                    <span class="audit-action">${escapeHtml(a.action)}</span>
                                    <span class="audit-entity">${escapeHtml(a.entity_type || '')} ${escapeHtml(a.entity_name || '')}</span>
                                </div>
                                <span class="audit-time">${formatRelativeDate(a.created_at)}</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            ` : ''}
        `;

    } catch (error) {
        console.error('Error loading org detail:', error);
        body.innerHTML = '<p style="color: var(--color-error); padding: 24px;">Error loading organization details.</p>';
    }
}

// ===== Plan Override Modal =====
const PLAN_FEATURE_TOGGLES = {
    royal_chat: 'override-royal-chat',
    autonomous_mode: 'override-autonomous',
    business_learning: 'override-learning',
    fatigue_protection: 'override-fatigue',
    performance_metrics: 'override-metrics',
    visit_attribution: 'override-attribution',
    white_label: 'override-whitelabel'
};
const PLAN_NUMERIC_OVERRIDES = {
    members: 'override-members',
    emails_monthly: 'override-emails',
    sms_monthly: 'override-sms',
    royal_queries_monthly: 'override-ai-queries',
    max_automations: 'override-automations'
};

// The chosen plan's own limits, before any override.
function planDefaultsFor(org, planType, tier) {
    if (typeof getPlanLimits !== 'function') return {};
    return getPlanLimits({
        plan_type: planType,
        subscription_tier: planType === 'subscription' ? (tier || null) : null,
        appsumo_tier: org?.appsumo_tier,
        has_royalty_pro: org?.has_royalty_pro
    }) || {};
}

// Only what differs from the plan is an override. {} clears them (admin_update_organization_plan).
// Saving every toggle used to pin the OLD plan's features: Free → Growth kept Royal chat off.
function buildPlanOverrides(defaults, numeric, toggles) {
    const out = {};
    Object.entries(numeric).forEach(([key, raw]) => {
        const n = parseInt(raw, 10);
        if (raw !== '' && raw !== null && raw !== undefined && !Number.isNaN(n)) out[key] = n;
    });
    Object.entries(toggles).forEach(([key, on]) => {
        if (!!on !== !!defaults[key]) out[key] = !!on;
    });
    return out;
}

function setPlanToggles(values) {
    Object.entries(PLAN_FEATURE_TOGGLES).forEach(([key, id]) => {
        document.getElementById(id).checked = !!values[key];
    });
}

function modalPlanChoice() {
    const planType = document.getElementById('override-plan-type').value;
    const tier = planType === 'subscription' ? (document.getElementById('override-sub-tier').value || null) : null;
    return { planType, tier };
}

function syncPlanQuickset() {
    const { planType, tier } = modalPlanChoice();
    document.querySelectorAll('.plan-quickset-btn').forEach(btn => {
        const p = btn.dataset.plan;
        btn.classList.toggle('active', (p === 'free' && planType === 'free') || (planType === 'subscription' && p === tier));
    });
}

// A plan change in the modal resets the feature toggles to that plan's features.
function onModalPlanChange() {
    const org = allOrganizations.find(o => o.id === planOverrideOrgId);
    if (document.getElementById('override-plan-type').value !== 'subscription') {
        document.getElementById('override-sub-tier').value = '';
    }
    const { planType, tier } = modalPlanChoice();
    setPlanToggles(planDefaultsFor(org, planType, tier));
    syncPlanQuickset();
}

function openPlanOverride(orgId) {
    const org = allOrganizations.find(o => o.id === orgId);
    if (!org) return;

    planOverrideOrgId = orgId;
    const modal = document.getElementById('plan-override-modal');

    // Set current plan values
    document.getElementById('override-plan-type').value = org.plan_type || 'free';
    document.getElementById('override-sub-tier').value = org.subscription_tier || '';

    // Numeric overrides as stored; feature toggles as the org has them now (plan + overrides).
    const overrides = org.plan_limits_override || {};
    Object.entries(PLAN_NUMERIC_OVERRIDES).forEach(([key, id]) => {
        document.getElementById(id).value = overrides[key] ?? '';
    });
    const defaults = planDefaultsFor(org, org.plan_type || 'free', org.subscription_tier);
    setPlanToggles({ ...defaults, ...overrides });
    syncPlanQuickset();

    modal.classList.add('active');
}

async function savePlanOverride() {
    if (!planOverrideOrgId) return;

    const { planType, tier: subTier } = modalPlanChoice();
    if (planType === 'subscription' && !subTier) {
        showToast('Pick a tier for a subscription', 'error');
        return;
    }

    const org = allOrganizations.find(o => o.id === planOverrideOrgId);
    const numeric = {};
    Object.entries(PLAN_NUMERIC_OVERRIDES).forEach(([key, id]) => { numeric[key] = document.getElementById(id).value; });
    const toggles = {};
    Object.entries(PLAN_FEATURE_TOGGLES).forEach(([key, id]) => { toggles[key] = document.getElementById(id).checked; });
    const overrides = buildPlanOverrides(planDefaultsFor(org, planType, subTier), numeric, toggles);

    const saveBtn = document.getElementById('plan-save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
        const { data, error } = await supabase.rpc('admin_update_organization_plan', {
            p_org_id: planOverrideOrgId,
            p_plan_type: planType,
            p_subscription_tier: subTier,
            p_plan_limits_override: overrides // {} clears any stored overrides
        });

        if (error) throw error;

        // Log the action
        if (typeof AuditLog !== 'undefined') {
            const org = allOrganizations.find(o => o.id === planOverrideOrgId);
            AuditLog.log({
                organizationId: planOverrideOrgId,
                entityType: 'organization',
                entityId: planOverrideOrgId,
                entityName: org?.name || 'Unknown',
                action: 'plan_change',
                newData: { plan_type: planType, subscription_tier: subTier, overrides }
            });
        }

        closePlanOverride();
        showToast('Plan updated successfully', 'success');
        await loadOrganizations();

    } catch (error) {
        console.error('Error saving plan:', error);
        showToast('Error saving plan changes', 'error');
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Plan';
    }
}

// Back to the chosen plan exactly: numbers empty, features as the plan has them. Save then stores {}.
function clearPlanOverrides() {
    Object.values(PLAN_NUMERIC_OVERRIDES).forEach(id => { document.getElementById(id).value = ''; });
    const org = allOrganizations.find(o => o.id === planOverrideOrgId);
    const { planType, tier } = modalPlanChoice();
    setPlanToggles(planDefaultsFor(org, planType, tier));
}

function closePlanOverride() {
    document.getElementById('plan-override-modal').classList.remove('active');
    planOverrideOrgId = null;
}

// ===== Internal (left out of the Growth numbers) =====
async function toggleOrgInternal(orgId) {
    const org = allOrganizations.find(o => o.id === orgId);
    if (!org) return;
    const next = !org.is_internal;
    try {
        const { error } = await supabase.rpc('admin_set_org_internal', { p_org_id: orgId, p_internal: next });
        if (error) throw error;
        org.is_internal = next;
        applyOrgFilters();
        if (typeof AdminGrowth !== 'undefined') AdminGrowth.invalidate();
        showToast(next ? `"${org.name}" marked internal` : `"${org.name}" counts in Growth again`, 'success');
    } catch (error) {
        console.error('Error changing internal flag:', error);
        showToast('Error changing the internal flag', 'error');
    }
}

// ===== Delete Organization =====
function confirmDeleteOrg(orgId) {
    const org = allOrganizations.find(o => o.id === orgId);
    if (!org) return;

    DangerModal.show({
        title: 'Delete Organization',
        itemName: org.name,
        warningText: 'This will PERMANENTLY delete this organization and ALL its data: customers, automations, messages, knowledge, apps. This CANNOT be undone.',
        confirmPhrase: `DELETE ${(org.name || '').toUpperCase()}`,
        confirmButtonText: 'Delete Forever',
        onConfirm: async () => {
            try {
                const { error } = await supabase.rpc('admin_delete_organization', { p_org_id: orgId });
                if (error) throw error;

                showToast(`"${org.name}" deleted`, 'success');
                await loadOrganizations();
            } catch (error) {
                console.error('Error deleting org:', error);
                showToast('Error deleting organization', 'error');
            }
        }
    });
}

// ===== Remove User from Org =====
function showRemoveUserOptions(userId, userName) {
    const user = allUsers.find(u => u.id === userId);
    if (!user || !user.orgs || user.orgs.length === 0) return;

    if (user.orgs.length === 1) {
        confirmRemoveUser(userId, userName, user.orgs[0].org_id, user.orgs[0].org_name);
    } else {
        const orgList = user.orgs.map((o, i) => `${i + 1}. ${o.org_name}`).join('\n');
        const choice = prompt(`${userName} belongs to multiple organizations:\n\n${orgList}\n\nEnter the number to remove from:`);
        if (!choice) return;
        const idx = parseInt(choice) - 1;
        if (idx >= 0 && idx < user.orgs.length) {
            confirmRemoveUser(userId, userName, user.orgs[idx].org_id, user.orgs[idx].org_name);
        }
    }
}

function confirmRemoveUser(userId, userName, orgId, orgName) {
    DangerModal.show({
        title: 'Remove User from Organization',
        itemName: `${userName} from ${orgName}`,
        warningText: 'This user will lose access to this organization and all its data.',
        confirmPhrase: 'REMOVE USER',
        confirmButtonText: 'Remove User',
        onConfirm: async () => {
            try {
                const { error } = await supabase.rpc('admin_remove_user_from_org', {
                    p_user_id: userId,
                    p_org_id: orgId
                });
                if (error) throw error;

                showToast(`Removed ${userName} from ${orgName}`, 'success');
                await loadUsers();
            } catch (error) {
                console.error('Error removing user:', error);
                showToast('Error removing user', 'error');
            }
        }
    });
}

// ===== Password Reset =====
async function resetPassword(userId, email) {
    if (!confirm(`Send a password reset email to ${email}?`)) return;

    try {
        const session = await getValidSession();
        const response = await fetch(`${supabase.supabaseUrl}/functions/v1/admin-actions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`
            },
            body: JSON.stringify({
                action: 'reset_password',
                email: email
            })
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(err.error || 'Failed to reset password');
        }

        showToast(`Password reset email sent to ${email}`, 'success');

    } catch (error) {
        console.error('Error resetting password:', error);
        showToast('Error sending password reset', 'error');
    }
}

// ===== Impersonation: View as Org =====
async function viewAsOrg(orgId, orgName) {
    if (!confirm(`Switch to viewing as "${orgName}"? You'll see the app from their perspective.`)) return;

    try {
        const { data, error } = await supabase.rpc('admin_start_impersonation', { p_org_id: orgId });
        if (error) throw error;

        // Store in sessionStorage for the impersonation check in utils.js
        sessionStorage.setItem('adminViewAsOrg', JSON.stringify({
            orgId: orgId,
            orgName: orgName
        }));

        // Redirect to dashboard
        window.location.href = '/app/dashboard.html';

    } catch (error) {
        console.error('Error starting impersonation:', error);
        showToast('Error switching to org view', 'error');
    }
}

// ===== Event Listeners =====
function setupEventListeners() {
    // Tab switching
    document.querySelectorAll('.admin-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const tabId = tab.dataset.tab;
            switchTab(tabId);
        });
    });

    // Org search (debounced)
    let orgSearchTimeout;
    document.getElementById('org-search-input').addEventListener('input', () => {
        clearTimeout(orgSearchTimeout);
        orgSearchTimeout = setTimeout(applyOrgFilters, 300);
    });

    // Plan filter
    document.getElementById('plan-filter').addEventListener('change', applyOrgFilters);

    // Org pagination
    document.getElementById('orgs-prev-page').addEventListener('click', () => {
        if (orgPage > 1) { orgPage--; renderOrganizations(); updateOrgPagination(); }
    });
    document.getElementById('orgs-next-page').addEventListener('click', () => {
        const totalPages = Math.ceil(organizations.length / PAGE_SIZE);
        if (orgPage < totalPages) { orgPage++; renderOrganizations(); updateOrgPagination(); }
    });

    // App search (debounced)
    let appSearchTimeout;
    document.getElementById('app-search-input').addEventListener('input', () => {
        clearTimeout(appSearchTimeout);
        appSearchTimeout = setTimeout(applyAppFilters, 300);
    });

    // App type filter
    document.getElementById('app-type-filter').addEventListener('change', applyAppFilters);

    // App pagination
    document.getElementById('apps-prev-page').addEventListener('click', () => {
        if (appPage > 1) { appPage--; renderApps(); updateAppPagination(); }
    });
    document.getElementById('apps-next-page').addEventListener('click', () => {
        const totalPages = Math.ceil(apps.length / PAGE_SIZE);
        if (appPage < totalPages) { appPage++; renderApps(); updateAppPagination(); }
    });

    // User search (debounced)
    let userSearchTimeout;
    document.getElementById('user-search-input').addEventListener('input', () => {
        clearTimeout(userSearchTimeout);
        userSearchTimeout = setTimeout(applyUserFilters, 300);
    });

    // User pagination
    document.getElementById('users-prev-page').addEventListener('click', () => {
        if (userPage > 1) { userPage--; renderUsers(); updateUserPagination(); }
    });
    document.getElementById('users-next-page').addEventListener('click', () => {
        const totalPages = Math.ceil(users.length / PAGE_SIZE);
        if (userPage < totalPages) { userPage++; renderUsers(); updateUserPagination(); }
    });

    // Org detail modal
    document.getElementById('org-detail-close').addEventListener('click', () => {
        document.getElementById('org-detail-modal').classList.remove('active');
    });
    document.getElementById('org-detail-modal').addEventListener('click', (e) => {
        if (e.target.classList.contains('modal-overlay')) {
            document.getElementById('org-detail-modal').classList.remove('active');
        }
    });

    // Plan override modal
    document.getElementById('plan-override-close').addEventListener('click', closePlanOverride);
    document.getElementById('plan-override-modal').addEventListener('click', (e) => {
        if (e.target.classList.contains('modal-overlay')) closePlanOverride();
    });
    document.getElementById('plan-save-btn').addEventListener('click', savePlanOverride);
    document.getElementById('plan-clear-override').addEventListener('click', clearPlanOverrides);

    // Plan quick-set buttons and the two selects
    document.querySelectorAll('.plan-quickset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const plan = btn.dataset.plan;
            if (plan === 'free') {
                document.getElementById('override-plan-type').value = 'free';
                document.getElementById('override-sub-tier').value = '';
            } else {
                document.getElementById('override-plan-type').value = 'subscription';
                document.getElementById('override-sub-tier').value = plan;
            }
            onModalPlanChange();
        });
    });
    document.getElementById('override-plan-type').addEventListener('change', onModalPlanChange);
    document.getElementById('override-sub-tier').addEventListener('change', onModalPlanChange);

    // Escape key for modals
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.getElementById('org-detail-modal').classList.remove('active');
            closePlanOverride();
        }
    });
}

async function switchTab(tabId) {
    currentTab = tabId;

    document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
    document.querySelector(`.admin-tab[data-tab="${tabId}"]`).classList.add('active');

    document.getElementById('tab-growth').style.display = tabId === 'growth' ? 'block' : 'none';
    document.getElementById('tab-orgs').style.display = tabId === 'orgs' ? 'block' : 'none';
    document.getElementById('tab-apps').style.display = tabId === 'apps' ? 'block' : 'none';
    document.getElementById('tab-users').style.display = tabId === 'users' ? 'block' : 'none';

    // Growth reloads only if something changed (period, the toggle, an internal flag)
    if (tabId === 'growth' && typeof AdminGrowth !== 'undefined') {
        AdminGrowth.load();
    }

    // Lazy-load users on first tab switch
    if (tabId === 'users' && allUsers.length === 0) {
        await loadUsers();
    }

    // Lazy-load apps on first tab switch
    if (tabId === 'apps' && allApps.length === 0) {
        await loadApps();
    }
}

// ===== Utility Functions =====
const escapeHtml = AppUtils.escapeHtml;

function formatRelativeDate(dateStr) {
    if (!dateStr) return 'Unknown';
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now - date;
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;
    if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// Global function references for onclick handlers
window.openOrgDetail = openOrgDetail;
window.openPlanOverride = openPlanOverride;
window.confirmDeleteOrg = confirmDeleteOrg;
window.toggleOrgInternal = toggleOrgInternal;
window.viewAsOrg = viewAsOrg;
window.openAppAsOrg = openAppAsOrg;
window.resetPassword = resetPassword;
window.showRemoveUserOptions = showRemoveUserOptions;

// Initialize on page load
document.addEventListener('DOMContentLoaded', initAdmin);
