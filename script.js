// ===== Supabase Configuration =====
const SUPABASE_URL = 'https://vhpmmfhfwnpmavytoomd.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZocG1tZmhmd25wbWF2eXRvb21kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk1OTgyMDYsImV4cCI6MjA4NTE3NDIwNn0.6JmfnTTR8onr3ZgFpzdZa4BbVBraUyePVEUHOJgxmuk';

const supabaseClient = window.supabase?.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ===== Auth Code Exchange (safety net for email verification landing here) =====
(function handleAuthCodeOnLandingPage() {
    const authCode = new URLSearchParams(window.location.search).get('code');
    if (authCode && supabaseClient) {
        supabaseClient.auth.exchangeCodeForSession(authCode).then(({ error }) => {
            if (!error) {
                window.location.href = '/app/intelligence.html';
            }
        });
    }
})();

// ===== Mobile Menu =====
const mobileMenuBtn = document.querySelector('.mobile-menu-btn');
const mobileMenuOverlay = document.getElementById('mobile-menu-overlay');
const mobileMenuDrawer = document.getElementById('mobile-menu-drawer');
const mobileMenuClose = document.querySelector('.mobile-menu-close');
const mobileMenuLinks = document.querySelectorAll('.mobile-menu-link');
const mobileMenuCTA = document.querySelectorAll('.mobile-menu-cta a');

// Store the last focused element before opening menu
let lastFocusedElement = null;

// All focusable elements in the drawer
function getFocusableElements() {
    return mobileMenuDrawer?.querySelectorAll(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) || [];
}

function openMobileMenu() {
    if (!mobileMenuDrawer) return;

    // Store current focus
    lastFocusedElement = document.activeElement;

    // Add active classes
    mobileMenuBtn?.classList.add('active');
    mobileMenuOverlay?.classList.add('active');
    mobileMenuDrawer.classList.add('active');
    document.body.classList.add('mobile-menu-open');

    // Update ARIA
    mobileMenuOverlay?.setAttribute('aria-hidden', 'false');
    mobileMenuDrawer.setAttribute('aria-hidden', 'false');
    mobileMenuBtn?.setAttribute('aria-expanded', 'true');

    // Focus the close button
    setTimeout(() => {
        mobileMenuClose?.focus();
    }, 100);
}

function closeMobileMenu() {
    if (!mobileMenuDrawer) return;

    // Remove active classes
    mobileMenuBtn?.classList.remove('active');
    mobileMenuOverlay?.classList.remove('active');
    mobileMenuDrawer.classList.remove('active');
    document.body.classList.remove('mobile-menu-open');

    // Update ARIA
    mobileMenuOverlay?.setAttribute('aria-hidden', 'true');
    mobileMenuDrawer.setAttribute('aria-hidden', 'true');
    mobileMenuBtn?.setAttribute('aria-expanded', 'false');

    // Restore focus
    if (lastFocusedElement) {
        lastFocusedElement.focus();
    }
}

// Focus trap - keep focus within drawer when open
function handleFocusTrap(e) {
    if (!mobileMenuDrawer || !mobileMenuDrawer.classList.contains('active')) return;

    const focusable = getFocusableElements();
    const firstFocusable = focusable[0];
    const lastFocusable = focusable[focusable.length - 1];

    if (e.key === 'Tab') {
        if (e.shiftKey) {
            if (document.activeElement === firstFocusable) {
                e.preventDefault();
                lastFocusable?.focus();
            }
        } else {
            if (document.activeElement === lastFocusable) {
                e.preventDefault();
                firstFocusable?.focus();
            }
        }
    }
}

// Event listeners
if (mobileMenuBtn && mobileMenuDrawer) {
    // Toggle button
    mobileMenuBtn.addEventListener('click', () => {
        if (mobileMenuDrawer.classList.contains('active')) {
            closeMobileMenu();
        } else {
            openMobileMenu();
        }
    });

    // Close button
    mobileMenuClose?.addEventListener('click', closeMobileMenu);

    // Overlay click
    mobileMenuOverlay?.addEventListener('click', closeMobileMenu);

    // Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && mobileMenuDrawer.classList.contains('active')) {
            closeMobileMenu();
        }
    });

    // Focus trap
    document.addEventListener('keydown', handleFocusTrap);

    // Close on navigation link click
    mobileMenuLinks.forEach(link => {
        link.addEventListener('click', () => {
            const href = link.getAttribute('href');
            if (href?.startsWith('#')) {
                setTimeout(closeMobileMenu, 150);
            }
        });
    });

    // Close on CTA click for anchor links.
    // #mobile-cta-btn is excluded: it has its own handler that closes the drawer
    // and then focuses the prompt. This one restores focus to the hamburger on
    // close, which would yank focus straight back out of the textarea.
    mobileMenuCTA.forEach(link => {
        if (link.id === 'mobile-cta-btn') return;
        link.addEventListener('click', () => {
            const href = link.getAttribute('href');
            if (href?.startsWith('#')) {
                setTimeout(closeMobileMenu, 150);
            }
        });
    });

    // Close on window resize above breakpoint
    let resizeTimer;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (window.innerWidth > 768 && mobileMenuDrawer.classList.contains('active')) {
                closeMobileMenu();
            }
        }, 100);
    });
}

// ===== Smooth Scroll for Anchor Links =====
document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
        const targetId = this.getAttribute('href');
        if (targetId === '#') return;

        const targetElement = document.querySelector(targetId);
        if (targetElement) {
            e.preventDefault();
            const navHeight = document.querySelector('.navbar').offsetHeight;
            const targetPosition = targetElement.offsetTop - navHeight - 20;

            window.scrollTo({
                top: targetPosition,
                behavior: 'smooth'
            });

            // One-click path to the AI: land the cursor in the textarea after scrolling
            if (targetId === '#discovery-card') {
                setTimeout(() => document.getElementById('hero-business-prompt')?.focus(), 400);
            }
        }
    });
});

// ===== FAQ Accordion =====
document.addEventListener('click', (e) => {
    const q = e.target.closest('.faq-question');
    if (!q) return;
    const item = q.closest('.faq-item');
    if (!item) return;
    const isOpen = item.classList.toggle('open');
    q.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
});

// ===== Navbar Background on Scroll =====
const navbar = document.querySelector('.navbar');

// Throttled scroll handler (optimized - fires at most once per 50ms)
let lastScrollTime = 0;
let lastScrollY = window.pageYOffset;
window.addEventListener('scroll', () => {
    if (!navbar) return;
    const now = Date.now();
    if (now - lastScrollTime < 50) return;
    lastScrollTime = now;

    const currentY = window.pageYOffset;

    if (currentY > 100) {
        navbar.style.boxShadow = '0 4px 6px -1px rgba(0, 0, 0, 0.1)';
    } else {
        navbar.style.boxShadow = 'none';
    }

    // Hide on scroll down, reveal on scroll up. Never hide at the very top
    // or while the mobile menu is open.
    if (!document.body.classList.contains('mobile-menu-open')) {
        if (currentY > lastScrollY && currentY > 120) {
            navbar.classList.add('navbar--hidden');
        } else if (currentY < lastScrollY) {
            navbar.classList.remove('navbar--hidden');
        }
    }

    lastScrollY = currentY;
});

// ===== Rotating Word Animation =====
// Default English words (used before i18n loads)
let rotatingWords = ['Person', 'Founder', 'Entrepreneur', 'Owner', 'Creator', 'Mother', 'Woman'];
let titleTemplate = 'One {word}.';
let currentWordIndex = 0;
let rotationInterval = null;
const rotatingWordElement = document.getElementById('rotating-word');
const titleLine1Element = document.getElementById('title-line-1');

function updateTitleWithWord(word) {
    if (titleLine1Element && rotatingWordElement) {
        // Split template by {word} and build the structure
        const parts = titleTemplate.split('{word}');
        const beforeWord = parts[0] || '';
        const afterWord = parts[1] || '';

        // Clear and rebuild the title line
        titleLine1Element.innerHTML = '';
        titleLine1Element.appendChild(document.createTextNode(beforeWord));

        const wordSpan = document.createElement('span');
        wordSpan.className = 'rotating-word';
        wordSpan.id = 'rotating-word';
        wordSpan.textContent = word;
        titleLine1Element.appendChild(wordSpan);

        titleLine1Element.appendChild(document.createTextNode(afterWord));
    }
}

function startRotation() {
    if (rotationInterval) clearInterval(rotationInterval);

    const wordSpan = document.getElementById('rotating-word');
    if (!wordSpan || rotatingWords.length === 0) return;

    rotationInterval = setInterval(() => {
        // Fade out and scale down
        wordSpan.style.opacity = '0';
        wordSpan.style.transform = 'translateY(-8px) scale(0.95)';

        setTimeout(() => {
            // Change word
            currentWordIndex = (currentWordIndex + 1) % rotatingWords.length;
            wordSpan.textContent = rotatingWords[currentWordIndex];

            // Fade in and scale up with pop effect
            wordSpan.style.opacity = '1';
            wordSpan.style.transform = 'translateY(0) scale(1)';
        }, 250);
    }, 2500);
}

// Initialize with current language when i18n is ready
function initRotatingWords() {
    if (typeof I18n !== 'undefined' && I18n.t) {
        const translatedWords = I18n.t('hero.rotatingWords');
        const translatedTemplate = I18n.t('hero.titleLine1');

        // Update words array if translation exists and is an array
        if (Array.isArray(translatedWords) && translatedWords.length > 0) {
            rotatingWords = translatedWords;
        }

        // Update template if translation exists
        if (translatedTemplate && translatedTemplate !== 'hero.titleLine1') {
            titleTemplate = translatedTemplate;
        }

        // Reset to first word and update display
        currentWordIndex = 0;
        updateTitleWithWord(rotatingWords[0]);
        startRotation();
    }
}

// Listen for i18n events
window.addEventListener('i18n:ready', initRotatingWords);
window.addEventListener('i18n:changed', initRotatingWords);

// Start rotation immediately with defaults (will be updated when i18n loads)
if (rotatingWordElement) {
    startRotation();
}

// ===== Modal Functions =====
function showSuccessModal() {
    const modal = document.getElementById('success-modal');
    modal.classList.add('active');

    // Trigger confetti - big celebration!
    if (typeof confetti === 'function') {
        const duration = 1000;
        const end = Date.now() + duration;
        const confettiZIndex = 2100; // Above modal (2000)

        // Continuous confetti rain
        const frame = () => {
            confetti({
                particleCount: 4,
                angle: 60,
                spread: 80,
                origin: { x: 0, y: 0.5 },
                colors: ['#7c3aed', '#a855f7', '#a855f7', '#10b981', '#f59e0b'],
                zIndex: confettiZIndex
            });
            confetti({
                particleCount: 4,
                angle: 120,
                spread: 80,
                origin: { x: 1, y: 0.5 },
                colors: ['#7c3aed', '#a855f7', '#a855f7', '#10b981', '#f59e0b'],
                zIndex: confettiZIndex
            });

            if (Date.now() < end) {
                requestAnimationFrame(frame);
            }
        };
        frame();

        // Big center bursts
        confetti({
            particleCount: 150,
            spread: 100,
            origin: { y: 0.6 },
            colors: ['#7c3aed', '#a855f7', '#a855f7', '#10b981', '#f59e0b'],
            scalar: 1.2,
            zIndex: confettiZIndex
        });

        setTimeout(() => {
            confetti({
                particleCount: 100,
                spread: 120,
                origin: { y: 0.5 },
                colors: ['#7c3aed', '#a855f7', '#a855f7', '#10b981', '#f59e0b'],
                scalar: 1.5,
                zIndex: confettiZIndex
            });
        }, 300);

        setTimeout(() => {
            confetti({
                particleCount: 80,
                spread: 150,
                origin: { y: 0.4 },
                colors: ['#7c3aed', '#a855f7', '#a855f7', '#10b981', '#f59e0b'],
                scalar: 1.3,
                zIndex: confettiZIndex
            });
        }, 600);
    }
}

function closeModal() {
    const modal = document.getElementById('success-modal');
    modal.classList.remove('active');
}

// Close modal on overlay click
document.getElementById('success-modal')?.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-overlay')) {
        closeModal();
    }
});

// Close modal on Escape key
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeModal();
    }
});

// ===== CAPTCHA State =====
let turnstileToken = null;
function onTurnstileSuccess(token) {
    turnstileToken = token;
    const captchaError = document.getElementById('captcha-error');
    if (captchaError) captchaError.style.display = 'none';
}

// ===== Form Submission =====
const signupForm = document.getElementById('signup-form');

if (signupForm) {
    signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();

        const emailInput = signupForm.querySelector('input[type="email"]');
        const submitBtn = signupForm.querySelector('button[type="submit"]');
        const email = emailInput.value.trim();

        if (!email) return;

        // Store original button text for restoration
        const originalText = submitBtn.innerHTML;

        // Validate CAPTCHA (skip if site key not configured)
        const captchaWidget = document.querySelector('.cf-turnstile');
        const siteKey = captchaWidget?.getAttribute('data-sitekey');
        if (siteKey && siteKey !== 'YOUR_SITE_KEY' && !turnstileToken) {
            const captchaError = document.getElementById('captcha-error');
            if (captchaError) captchaError.style.display = 'block';
            return;
        }

        // Check rate limiting first
        if (window.RateLimiter && window.RateLimiter.isRateLimited('waitlist')) {
            const errorMsg = window.RateLimiter.getRateLimitErrorMessage('waitlist');
            submitBtn.innerHTML = errorMsg;
            submitBtn.style.background = '#f59e0b';
            setTimeout(() => {
                submitBtn.innerHTML = originalText;
                submitBtn.style.background = '';
            }, 3000);
            return;
        }

        // Disable button and show loading state
        submitBtn.disabled = true;
        const processingText = (typeof I18n !== 'undefined' && I18n.t) ? (I18n.t('cta.processing') || 'Processing...') : 'Processing...';
        submitBtn.innerHTML = `
            <svg class="spinner" width="20" height="20" viewBox="0 0 20 20" fill="none">
                <circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="2" stroke-dasharray="40" stroke-dashoffset="10">
                    <animateTransform attributeName="transform" type="rotate" from="0 10 10" to="360 10 10" dur="1s" repeatCount="indefinite"/>
                </circle>
            </svg>
            ${processingText}
        `;

        try {
            console.log('Attempting to insert email:', email);

            // Insert email into Supabase waitlist table
            const { data, error } = await supabaseClient
                .from('Waitlist')
                .insert([{ email: email }]);

            console.log('Supabase response:', { data, error });

            if (error) {
                console.error('Supabase error details:', error);
                // Check if it's a duplicate email error
                if (error.code === '23505') {
                    throw new Error('already_registered');
                }
                throw error;
            }

            // Record rate limit attempt on success
            if (window.RateLimiter) {
                window.RateLimiter.recordRateLimit('waitlist');
            }

            // Success - show modal with confetti
            emailInput.value = '';
            submitBtn.innerHTML = originalText;
            submitBtn.disabled = false;

            showSuccessModal();

        } catch (error) {
            console.error('Signup error:', error);

            // Handle duplicate email
            if (error.message === 'already_registered') {
                submitBtn.innerHTML = (typeof I18n !== 'undefined' && I18n.t) ? (I18n.t('cta.alreadySigned') || 'Already signed up!') : 'Already signed up!';
                submitBtn.style.background = '#f59e0b';
            } else {
                submitBtn.innerHTML = (typeof I18n !== 'undefined' && I18n.t) ? (I18n.t('cta.errorTryAgain') || 'Error. Try again.') : 'Error. Try again.';
                submitBtn.style.background = '#ef4444';
            }

            submitBtn.disabled = false;

            setTimeout(() => {
                submitBtn.innerHTML = originalText;
                submitBtn.style.background = '';
            }, 2500);
        }
    });
}

// ===== Intersection Observer for Animations =====
const observerOptions = {
    threshold: 0.1,
    rootMargin: '0px 0px -50px 0px'
};

const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            entry.target.classList.add('animate-in');
            observer.unobserve(entry.target);
        }
    });
}, observerOptions);

// Observe elements for animation
document.querySelectorAll('.feature-card, .step, .pricing-card, .comparison-card').forEach(el => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(20px)';
    el.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
    observer.observe(el);
});

// Add animation class styles
const style = document.createElement('style');
style.textContent = `
    .animate-in {
        opacity: 1 !important;
        transform: translateY(0) !important;
    }
`;
document.head.appendChild(style);

// ===== Start Automation Flow =====
function startAutomation(templateId) {
    // Store the selected template
    localStorage.setItem('royalty_selected_template', templateId);

    // Redirect to signup/login with template context
    // In the future, this could open a modal to collect company info first
    const templateUrl = '/app/login.html?template=' + encodeURIComponent(templateId);
    window.location.href = window.Analytics?.withAttribution ? window.Analytics.withAttribution(templateUrl) : templateUrl;
}

// ===== Stats Counter Animation =====
const statsObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            animateStats();
            statsObserver.unobserve(entry.target);
        }
    });
}, { threshold: 0.5 });

const heroStats = document.querySelector('.hero-stats');
if (heroStats) {
    statsObserver.observe(heroStats);
}

function animateStats() {
    const statNumbers = document.querySelectorAll('.stat-number');

    statNumbers.forEach(stat => {
        const finalText = stat.textContent.trim();

        // Handle specific formats: "60s", "40%", "24/7"
        if (finalText.includes('/')) {
            // Don't animate fractions like "24/7" - just keep as-is
            return;
        }

        const hasS = finalText.includes('s');
        const hasPercent = finalText.includes('%');
        const finalNum = parseInt(finalText);

        if (isNaN(finalNum)) return;

        // Animate with easing
        const duration = 1500;
        const startTime = performance.now();

        function update(currentTime) {
            const elapsed = currentTime - startTime;
            const progress = Math.min(elapsed / duration, 1);
            // Ease out cubic for smooth deceleration
            const eased = 1 - Math.pow(1 - progress, 3);
            const current = Math.round(finalNum * eased);

            let display = current.toString();
            if (hasS) display += 's';
            if (hasPercent) display += '%';
            stat.textContent = display;

            if (progress < 1) {
                requestAnimationFrame(update);
            }
        }

        requestAnimationFrame(update);
    });
}

// ===== Billing Toggle =====
const billingToggle = document.getElementById('billing-toggle');
if (billingToggle) {
    const monthlyLabel = document.querySelector('.toggle-label[data-period="monthly"]');
    const annualLabel = document.querySelector('.toggle-label[data-period="annual"]');
    const priceElements = document.querySelectorAll('.pricing-price .price[data-monthly]');

    // Set initial state
    updatePricing(false);

    billingToggle.addEventListener('change', () => {
        updatePricing(billingToggle.checked);
    });

    function updatePricing(isAnnual) {
        // Update labels
        if (monthlyLabel) monthlyLabel.classList.toggle('active', !isAnnual);
        if (annualLabel) annualLabel.classList.toggle('active', isAnnual);

        // Update prices
        priceElements.forEach(el => {
            const monthly = el.dataset.monthly;
            const annual = el.dataset.annual;
            if (monthly && annual) {
                el.textContent = '$' + (isAnnual ? annual : monthly);
            }
        });
    }
}

// ===== Hybrid AI Onboarding Flow =====
// States: CTA → Prompt (textarea) → Loading → Confirmation → Signup redirect

const EDGE_FUNCTION_URL = SUPABASE_URL + '/functions/v1/analyze-business-signup';
// Read Royal AI's status now, so it's cached before the visitor presses Build (js/ai-status.js).
window.AiStatus?.get();

// Store analysis result between states
let _analysisResult = null;
let _loadingStepTimer = null;
let _typewriterInterval = null;

// Store original text for each step on first call
function _initStepTexts() {
    document.querySelectorAll('#hero-loading-state .extraction-step-text').forEach(el => {
        if (!el.dataset.fulltext) el.dataset.fulltext = el.textContent;
    });
}

// Typewriter effect: reveals text character by character
function _typewriteStep(stepEl) {
    if (_typewriterInterval) { clearInterval(_typewriterInterval); _typewriterInterval = null; }
    const textEl = stepEl.querySelector('.extraction-step-text');
    if (!textEl || !textEl.dataset.fulltext) return;

    const fullText = textEl.dataset.fulltext;
    let i = 0;
    textEl.textContent = '';
    const cursor = document.createElement('span');
    cursor.className = 'typing-cursor';
    cursor.textContent = '|';
    textEl.appendChild(cursor);

    _typewriterInterval = setInterval(() => {
        if (i < fullText.length) {
            textEl.textContent = fullText.slice(0, i + 1);
            textEl.appendChild(cursor);
            i++;
        } else {
            clearInterval(_typewriterInterval);
            _typewriterInterval = null;
            cursor.remove();
        }
    }, 30);
}

// Show/hide the orb (centered above progress bar, no positioning needed)
function _showOrb(show) {
    const orb = document.getElementById('ai-thinking-orb');
    if (orb) orb.classList.toggle('visible', show);
}

// Update progress percentage text
function _updatePct(text) {
    const pctEl = document.getElementById('extraction-progress-pct');
    if (pctEl) pctEl.textContent = text;
}

// Cycle through loading steps for visual progress
function startLoadingSteps() {
    const steps = document.querySelectorAll('#hero-loading-state .extraction-step');
    const progressFill = document.getElementById('extraction-progress-fill');
    if (!steps.length) return;

    _initStepTexts();

    let currentStep = 0;
    const durations = [1200, 1500, 1800, 2500];
    const widths = ['20%', '45%', '70%', '88%'];

    // First step is already active via HTML class
    if (progressFill) progressFill.style.width = widths[0];
    _updatePct(widths[0]);
    _typewriteStep(steps[0]);
    _showOrb(true);

    function advanceStep() {
        if (currentStep < steps.length - 1) {
            // Complete current step
            steps[currentStep].classList.remove('active');
            steps[currentStep].classList.add('completed');
            // Snap completed step to full text
            const completedText = steps[currentStep].querySelector('.extraction-step-text');
            if (completedText && completedText.dataset.fulltext) {
                if (_typewriterInterval) { clearInterval(_typewriterInterval); _typewriterInterval = null; }
                completedText.textContent = completedText.dataset.fulltext;
                const cursor = completedText.querySelector('.typing-cursor');
                if (cursor) cursor.remove();
            }

            currentStep++;
            steps[currentStep].classList.add('active');
            if (progressFill) progressFill.style.width = widths[currentStep];
            _updatePct(widths[currentStep]);
            _typewriteStep(steps[currentStep]);
        }
        if (currentStep < steps.length - 1) {
            _loadingStepTimer = setTimeout(advanceStep, durations[currentStep]);
        }
    }

    _loadingStepTimer = setTimeout(advanceStep, durations[0]);
}

function completeLoadingSteps(callback) {
    if (_loadingStepTimer) { clearTimeout(_loadingStepTimer); _loadingStepTimer = null; }
    if (_typewriterInterval) { clearInterval(_typewriterInterval); _typewriterInterval = null; }
    const steps = document.querySelectorAll('#hero-loading-state .extraction-step');
    const progressFill = document.getElementById('extraction-progress-fill');
    const orb = document.getElementById('ai-thinking-orb');

    steps.forEach(s => {
        s.classList.remove('active');
        s.classList.add('completed');
        // Snap all text to full
        const textEl = s.querySelector('.extraction-step-text');
        if (textEl && textEl.dataset.fulltext) {
            textEl.textContent = textEl.dataset.fulltext;
            const cursor = textEl.querySelector('.typing-cursor');
            if (cursor) cursor.remove();
        }
    });
    if (progressFill) progressFill.style.width = '100%';
    _updatePct('100%');
    _showOrb(false);
    setTimeout(callback, 200);
}

function clearLoadingSteps() {
    if (_loadingStepTimer) { clearTimeout(_loadingStepTimer); _loadingStepTimer = null; }
    if (_typewriterInterval) { clearInterval(_typewriterInterval); _typewriterInterval = null; }
    const steps = document.querySelectorAll('#hero-loading-state .extraction-step');
    const progressFill = document.getElementById('extraction-progress-fill');
    const orb = document.getElementById('ai-thinking-orb');

    steps.forEach(s => {
        s.classList.remove('active', 'completed');
        // Restore full text
        const textEl = s.querySelector('.extraction-step-text');
        if (textEl && textEl.dataset.fulltext) {
            textEl.textContent = textEl.dataset.fulltext;
            const cursor = textEl.querySelector('.typing-cursor');
            if (cursor) cursor.remove();
        }
    });
    steps[0]?.classList.add('active');
    if (progressFill) progressFill.style.width = '0%';
    _updatePct('0%');
    _showOrb(false);
}

function showHeroState(stateId) {
    ['hero-cta-state', 'hero-prompt-state', 'hero-loading-state', 'hero-confirm-state', 'hero-preview-state'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = id === stateId ? 'block' : 'none';
    });
}

// CTA button → show prompt textarea
const heroCTABtn = document.getElementById('hero-cta-btn');
if (heroCTABtn) {
    heroCTABtn.addEventListener('click', () => {
        showHeroState('hero-prompt-state');
        document.getElementById('hero-business-prompt')?.focus();
    });
}

// Send a "Get Started" click to the discovery prompt rather than to a signup form.
// Textarea is shown by default — just scroll to it and focus (no reveal needed).
function scrollToDiscoveryPrompt() {
    const card = document.getElementById('discovery-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('hero-business-prompt')?.focus();
}

// Nav "Get Started Free" → mirror hero CTA behavior (smooth scroll + transition)
const navCTABtn = document.getElementById('nav-cta-btn');
if (navCTABtn) {
    navCTABtn.addEventListener('click', (e) => {
        e.preventDefault();
        scrollToDiscoveryPrompt();
    });
}

// Mobile drawer "Get Started Free" → same destination as the nav CTA.
// Close first, then focus: closeMobileMenu() restores focus to the hamburger,
// so focusing before it runs would lose the textarea.
const mobileCTABtn = document.getElementById('mobile-cta-btn');
if (mobileCTABtn) {
    mobileCTABtn.addEventListener('click', (e) => {
        e.preventDefault();
        closeMobileMenu();
        scrollToDiscoveryPrompt();
    });
}

// First keystroke in the textarea. This is the top of the real funnel: it
// separates "saw the page" from "engaged with the form", which is the single
// biggest drop-off on the site and is invisible to a page-view count.
// once:true — we want the start of typing, not every character.
const heroPromptEl = document.getElementById('hero-business-prompt');
if (heroPromptEl) {
    heroPromptEl.addEventListener('input', () => {
        window.Analytics?.track('hero_prompt_started');
    }, { once: true });
}

// Analyze button → call edge function → show confirmation
const analyzeBtn = document.getElementById('analyze-business-btn');
if (analyzeBtn) {
    analyzeBtn.addEventListener('click', handleAnalyzeBusiness);
}

// Confirm button → save to OnboardingStorage → redirect to signup
const confirmBtn = document.getElementById('confirm-and-signup-btn');
if (confirmBtn) {
    confirmBtn.addEventListener('click', handleConfirmAndSignup);
}

// "Claim My App — Free" → same destination as the old confirm button. The
// preview and confirm arms converge here so signup sees one code path.
const claimBtn = document.getElementById('claim-app-btn');
if (claimBtn) {
    claimBtn.addEventListener('click', handleConfirmAndSignup);
}

// Opening the details is a signal in its own right: it says the preview was
// close but not right. A high rate here means the extraction is the weak link.
document.querySelector('.preview-edit-details')?.addEventListener('toggle', function () {
    if (this.open) window.Analytics?.track('hero_preview_expanded');
}, { once: true });

// Retry button → go back to prompt state
const retryBtn = document.getElementById('retry-prompt-btn');
const previewRetryBtn = document.getElementById('preview-retry-btn');
if (previewRetryBtn) {
    previewRetryBtn.addEventListener('click', () => retryBtn?.click());
}
if (retryBtn) {
    retryBtn.addEventListener('click', () => {
        // A retry means step 2 showed them something wrong enough to start over.
        // High-signal: a rising rate here points at the AI extraction, not the UI.
        window.Analytics?.track('hero_retry_clicked', { had_analysis: !!_analysisResult });
        _analysisResult = null;
        _analysisToken++;  // invalidate any in-flight analysis so its results don't land
        stopOrbWordCycle();
        const statusRow = document.getElementById('confirm-status-row');
        if (statusRow) statusRow.classList.add('hidden');
        // Clear the confirm-state fields so the next analysis starts clean
        ['extracted-name','extracted-industry','extracted-customers','extracted-location','extracted-website']
            .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        showHeroState('hero-prompt-state');
        document.getElementById('hero-business-prompt')?.focus();
    });
}

// ── ?prompt= : the /loyalty-program/<industry> pages send visitors here with a
// sample description already written. Value only (never parsed as HTML), capped
// at 500 characters like the landing-page textarea. It beats a restored draft:
// the visitor just chose this text by clicking through. The prompt is then
// stripped from the address bar (and so from PostHog's pageview URL, since this
// runs before the deferred analytics script); `from` stays for attribution.
const HERO_URL_PROMPT = (function () {
    try {
        const params = new URLSearchParams(window.location.search);
        const value = (params.get('prompt') || '').slice(0, 500).trim();
        if (!value) return null;
        const from = (params.get('from') || '').replace(/[^a-z0-9-]/gi, '').slice(0, 60);
        params.delete('prompt');
        const qs = params.toString();
        history.replaceState(history.state, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
        return { value, from };
    } catch (e) {
        return null;
    }
})();

function applyPromptFromUrl() {
    if (!HERO_URL_PROMPT) return;
    const promptEl = document.getElementById('hero-business-prompt');
    if (!promptEl) return;
    showHeroState('hero-prompt-state');
    promptEl.value = HERO_URL_PROMPT.value;
    // window.Analytics is created by a deferred script, i.e. after this file runs.
    document.addEventListener('DOMContentLoaded', () => {
        window.Analytics?.track('hero_prompt_prefilled', { from: HERO_URL_PROMPT.from || null });
    }, { once: true });
    // On a phone the card sits below the headline, so the text they just sent
    // would be off screen. Bring it into view; no focus, so no keyboard pops up.
    window.addEventListener('load', () => {
        document.getElementById('discovery-card')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, { once: true });
}

// Restore onboarding data if returning user has saved data
function restoreOnboardingData() {
    if (typeof OnboardingStorage === 'undefined') return;

    const data = OnboardingStorage.get();
    if (!data) return;

    // Check auth — if authenticated, discard onboarding data and go to dashboard
    if (supabaseClient) {
        supabaseClient.auth.getSession().then(({ data: sessionData }) => {
            if (sessionData?.session) {
                OnboardingStorage.clear();
                window.location.href = '/app/intelligence.html';
                return;
            } else {
                applyOnboardingData(data);
            }
        });
        return;
    }

    applyOnboardingData(data);
}

function applyOnboardingData(data) {
    // If they have a business prompt, show the prompt state with their text pre-filled
    // (unless they arrived with one in the URL, which wins).
    if (data.businessPrompt && !HERO_URL_PROMPT) {
        showHeroState('hero-prompt-state');
        const promptEl = document.getElementById('hero-business-prompt');
        if (promptEl) promptEl.value = data.businessPrompt;
    }
}

restoreOnboardingData();
applyPromptFromUrl();

// ─── Word-cycling utility for the AI orb (item 3) ──────────────────
const ORB_WORD_KEYS = [
    'orbStatus.thinking',
    'orbStatus.ruminating',
    'orbStatus.analyzing',
    'orbStatus.building',
    'orbStatus.refining',
    'orbStatus.almostThere'
];
const ORB_WORD_FALLBACKS = {
    'orbStatus.thinking': 'Thinking',
    'orbStatus.ruminating': 'Ruminating',
    'orbStatus.analyzing': 'Analyzing',
    'orbStatus.building': 'Building',
    'orbStatus.refining': 'Refining',
    'orbStatus.almostThere': 'Almost there'
};
let _orbWordTimers = [];
let _analysisToken = 0;  // increments per analyze call; stale fetches are ignored
function _translateOrbWord(key) {
    if (window.I18n) {
        const t = I18n.t(key);
        if (t && !t.startsWith('orbStatus.')) return t;
    }
    return ORB_WORD_FALLBACKS[key] || 'Thinking';
}
function startOrbWordCycle(spanId) {
    const span = document.getElementById(spanId);
    if (!span) return;
    let idx = 0;
    span.textContent = _translateOrbWord(ORB_WORD_KEYS[idx]);
    const tick = setInterval(() => {
        idx = (idx + 1) % ORB_WORD_KEYS.length;
        span.classList.add('fade-out');
        const swap = setTimeout(() => {
            span.textContent = _translateOrbWord(ORB_WORD_KEYS[idx]);
            span.classList.remove('fade-out');
        }, 350);
        _orbWordTimers.push(swap);
    }, 1800);
    _orbWordTimers.push(tick);
}
function stopOrbWordCycle() {
    _orbWordTimers.forEach(t => { clearInterval(t); clearTimeout(t); });
    _orbWordTimers = [];
}

// ─── Smart business name guess from prompt text ────────────────────
// Lives in app/app-config-fallback.js (loaded before this file) so the homepage,
// get-started and the tests share one implementation.
function guessBusinessNameFromPrompt(prompt) {
    try {
        return (window.AppConfigFallback && AppConfigFallback.guessName) ? AppConfigFallback.guessName(prompt) : '';
    } catch (e) {
        return '';
    }
}

// ── Preview variant ────────────────────────────────────────────────────────
// The pre-signup app preview replaces the extracted-fields confirm step. It is
// behind a flag so it can be A/B'd against the old confirm state rather than
// eyeballed against last month's numbers, which seasonality would confound.
//
// Resolution order: explicit URL param (?preview=0 is the kill switch) →
// PostHog flag `hero_app_preview` if one is configured → on.
// Until the PostHog flag exists this ships on for everyone, killable per-visit.
function isPreviewVariant() {
    try {
        const param = new URLSearchParams(window.location.search).get('preview');
        if (param === '0' || param === 'false') return false;
        if (param === '1' || param === 'true') return true;
        const flag = window.posthog?.getFeatureFlag?.('hero_app_preview');
        if (flag === 'control' || flag === false) return false;
        if (flag === 'preview' || flag === true) return true;
    } catch (e) { /* fall through to default */ }
    return true;
}

// The five extracted fields exist exactly once in the document. Move that one
// node into whichever state is showing rather than duplicating the ids.
function moveExtractedFieldsTo(mountId) {
    const mount = document.getElementById(mountId);
    const fields = document.getElementById('extracted-fields');
    if (!mount || !fields || fields.parentElement === mount) return;
    mount.appendChild(fields);
    const hint = document.querySelector('.extracted-edit-hint');
    if (hint) mount.appendChild(hint);
}

// Render the preview from whatever we know. Never throws, never shows an error:
// a visible failure here is worse than the report it replaced, because it lands
// exactly where the payoff was promised.
function renderHeroPreview(extracted, prompt) {
    // When the analysis failed, the description's own words still name the trade
    // (AppConfigFallback.detectNiche). Fill the empty industry field from them so
    // the preview note, and the signup that follows, carry a real industry rather
    // than "small business".
    const industrySelectEl = document.getElementById('extracted-industry');
    let industry = extracted?.industry || industrySelectEl?.value || '';
    if (!industry) {
        let niche = null;
        try { niche = window.AppConfigFallback?.detectNiche?.(prompt) || null; } catch (e) { niche = null; }
        if (niche) {
            industry = niche.industry;
            if (industrySelectEl && !industrySelectEl.value) industrySelectEl.value = niche.industry;
        }
    }
    const businessName = document.getElementById('extracted-name')?.value?.trim()
        || extracted?.businessName || '';

    let config;
    try {
        config = window.AppConfigFallback
            ? AppConfigFallback.build({ prompt, industry, businessName })
            : null;
    } catch (e) {
        console.error('Preview config failed:', e);
        config = null;
    }
    if (!config) return false;

    // Localised, not string-concatenated. Possessives and word order differ per
    // language, so the name is interpolated into a translated sentence rather
    // than glued onto an English one.
    const titleEl = document.getElementById('hero-preview-title');
    if (titleEl) {
        const tr = (key, fallback) => {
            try {
                const v = window.I18n && I18n.t(key);
                if (v && v !== key) return v;
            } catch (e) { /* fall through */ }
            return fallback;
        };
        titleEl.textContent = businessName
            ? tr('hero.previewTitle', "Here's {name}'s loyalty app").replace('{name}', businessName)
            : tr('hero.previewTitleGeneric', "Here's your loyalty app");
    }

    // Only use the select's label when an industry was actually chosen. Reading
    // selectedOptions blindly returns the placeholder option, which produced
    // "Built from our Select your industry template" whenever extraction failed.
    const industrySelect = document.getElementById('extracted-industry');
    const industryLabel = (industrySelect && industrySelect.value)
        ? (industrySelect.selectedOptions?.[0]?.textContent?.trim() || '')
        : '';

    let rendered = false;
    try {
        rendered = window.AppPreviewCard
            ? AppPreviewCard.render('hero-preview-mount', config, { industryLabel })
            : false;
    } catch (e) {
        console.error('Preview render failed:', e);
        rendered = false;
    }
    if (!rendered) return false;

    moveExtractedFieldsTo('preview-fields-mount');
    _previewConfig = config;

    // Which field they correct tells us which part of the extraction is weakest.
    // once per field, so this counts people not keystrokes.
    ['extracted-name', 'extracted-industry', 'extracted-customers', 'extracted-location', 'extracted-website']
        .forEach(id => {
            const el = document.getElementById(id);
            if (!el || el.dataset.previewEditTracked) return;
            el.dataset.previewEditTracked = '1';
            el.addEventListener('change', () => {
                window.Analytics?.track('hero_preview_edited', { field: id });
            }, { once: true });
        });

    window.Analytics?.track('hero_preview_shown', {
        source: config.source,
        industry: industry || null,
        reward_count: (config.rewards || []).length,
        latency_ms: _previewLatencyMs
    });
    if (config.source !== 'template') {
        window.Analytics?.track('hero_config_fallback', { reason: config.source });
    }
    return true;
}

// Config backing the preview currently on screen, handed to signup so the app
// can actually be created from it. Declared here (not inside the handler) so
// handleConfirmAndSignup can read it.
let _previewConfig = null;
let _previewLatencyMs = null;

// "Add a few more words" under the box, shown when Build My App is pressed with too little.
function showPromptHint(show) {
    const hint = document.getElementById('hero-prompt-hint');
    if (hint) hint.hidden = !show;
}
document.getElementById('hero-business-prompt')?.addEventListener('input', () => showPromptHint(false));

// Main analysis handler — loader, then the app preview (or the legacy confirm
// state when the preview variant is off).
async function handleAnalyzeBusiness() {
    const promptEl = document.getElementById('hero-business-prompt');
    const prompt = promptEl?.value?.trim() || '';

    if (prompt.length < 10) {
        promptEl?.focus();
        promptEl?.classList.add('shake');
        setTimeout(() => promptEl?.classList.remove('shake'), 500);
        // The shake alone said nothing: a visitor on 2026-12-06 took four minutes to get past it.
        showPromptHint(true);
        // People bouncing off this validation look identical to people who never
        // engaged at all, unless we say so.
        window.Analytics?.track('hero_analyze_rejected', { reason: 'too_short', length: prompt.length });
        return;
    }
    showPromptHint(false);

    window.Analytics?.track('hero_analyze_clicked', { prompt_length: prompt.length });

    // Bump the analysis token so any prior in-flight fetch gets ignored
    const myToken = ++_analysisToken;

    // Save prompt immediately
    if (typeof OnboardingStorage !== 'undefined') {
        OnboardingStorage.setBusinessPrompt(prompt);
    }

    // Pre-fill the name field with a smart guess so the user has something
    // to look at instantly instead of a blank form.
    const nameEl = document.getElementById('extracted-name');
    const industryEl = document.getElementById('extracted-industry');
    const customersEl = document.getElementById('extracted-customers');
    const locationEl = document.getElementById('extracted-location');
    const websiteEl = document.getElementById('extracted-website');
    const summaryEl = document.getElementById('hero-business-summary');

    const guess = guessBusinessNameFromPrompt(prompt);
    if (nameEl) nameEl.value = guess;

    // Track which fields the user has touched so we don't overwrite their edits
    const fieldsToTrack = [nameEl, industryEl, customersEl, locationEl, websiteEl].filter(Boolean);
    const touched = new Set();
    // Pre-mark the name as "touched by user" only if they actually edit it
    fieldsToTrack.forEach(el => {
        const onDirty = () => touched.add(el.id);
        el.addEventListener('input', onDirty, { once: true });
        el.addEventListener('change', onDirty, { once: true });
    });

    const usePreview = isPreviewVariant();
    const startedAt = Date.now();
    let extracted = {};
    const statusRow = document.getElementById('confirm-status-row');

    if (usePreview) {
        // There is a real 10-20 second wait to fill now, and the loader built for
        // it has been sitting here fully implemented with zero callers. Its step 3
        // label — "Building your loyalty program..." — finally becomes literally
        // true. The confirm-state orb is NOT started here; running both would
        // double-animate.
        showHeroState('hero-loading-state');
        clearLoadingSteps();
        startLoadingSteps();
    } else {
        // Control arm: the old behaviour, straight to the editable fields.
        showHeroState('hero-confirm-state');
        if (statusRow) statusRow.classList.remove('hidden');
        startOrbWordCycle('confirm-status-word');
    }

    window.Analytics?.track('hero_build_started', {
        prompt_length: prompt.length,
        variant: usePreview ? 'preview' : 'control'
    });

    // Detect language
    const lang = document.documentElement.lang || 'en';

    // The fetch below had no timeout. A hung edge function left the loader
    // spinning forever with no way out — the worst possible outcome for a step
    // whose entire job is to end in a payoff.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    try {
        // Royal AI in early access (credits out, or switched off): skip the call. The visitor
        // gets the template app after a short build animation, not a 25-second wait for an
        // error. `return` here still runs the finally block, which renders the preview.
        const aiStatus = window.AiStatus ? await window.AiStatus.get() : { enabled: true };
        if (myToken !== _analysisToken) return;
        if (!aiStatus.enabled) {
            window.Analytics?.track('hero_ai_skipped', { reason: 'status', variant: usePreview ? 'preview' : 'control' });
            if (usePreview) await new Promise(r => setTimeout(r, 2700));
            if (statusRow) statusRow.classList.add('hidden');
            return;
        }

        const response = await fetch(EDGE_FUNCTION_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY, 'Authorization': `Bearer ${SUPABASE_ANON_KEY}` },
            body: JSON.stringify({
                businessPrompt: prompt,
                language: lang
            }),
            signal: controller.signal
        });

        const data = await response.json();

        // If the user hit Start Over or triggered a new analyze, this fetch is stale
        if (myToken !== _analysisToken) return;

        // The server found Royal AI off (first visitor after the credits ran out). Same
        // designed path as above, not an error.
        if (window.AiStatus?.isUnavailable(data)) {
            window.AiStatus.markUnavailable();
            window.Analytics?.track('hero_ai_skipped', { reason: 'server', variant: usePreview ? 'preview' : 'control' });
            if (statusRow) statusRow.classList.add('hidden');
            return;
        }

        if (!data.success || !data.analysis) {
            throw new Error(data.error || 'Analysis failed');
        }

        _analysisResult = data.analysis;

        // Stream AI results into fields the user hasn't touched
        extracted = data.analysis.extractedDetails || {};
        const maybeFill = (el, value) => {
            if (!el || !value) return;
            if (touched.has(el.id)) return;  // user has edited — don't overwrite
            el.value = value;
        };
        maybeFill(nameEl, extracted.businessName);
        maybeFill(industryEl, extracted.industry);
        maybeFill(customersEl, extracted.customerCount);
        maybeFill(locationEl, extracted.location);
        maybeFill(websiteEl, extracted.websiteUrl);
        if (summaryEl && !summaryEl.textContent.trim()) {
            summaryEl.textContent = data.analysis.businessSummary || '';
        }

        // Hide the status row — analysis complete
        if (statusRow) statusRow.classList.add('hidden');
        window.Analytics?.track('hero_analysis_succeeded', {
            industry: extracted.industry || null,
            had_website: !!extracted.websiteUrl
        });
    } catch (err) {
        if (myToken !== _analysisToken) return;  // stale — user has moved on
        console.error('Analysis error:', err);
        // The user can still proceed from here, so an outage of
        // analyze-business-signup is completely invisible from the outside —
        // conversion just quietly sags. This event is the only alarm we get.
        window.Analytics?.track('hero_analysis_failed', {
            message: String(err && err.message || err),
            aborted: !!(err && err.name === 'AbortError')
        });
        if (statusRow) statusRow.classList.add('hidden');

        // The preview arm shows NO error text. A visitor who was promised their
        // app must not be handed an apology instead — the finally block below
        // renders a template app for them regardless. Only the control arm keeps
        // the old inline hint.
        const confirmState = usePreview ? null : document.getElementById('hero-confirm-state');
        confirmState?.querySelector('.extraction-error-msg')?.remove();
        if (confirmState) {
            const errMsg = document.createElement('p');
            errMsg.className = 'extraction-error-msg';
            errMsg.style.cssText = 'color: #dc2626; font-size: 0.8rem; text-align: center; margin-top: 4px;';
            errMsg.textContent = 'Couldn\u2019t auto-fill your details \u2014 please review and edit the fields above.';
            confirmState.querySelector('.extracted-edit-hint')?.after(errMsg);
            setTimeout(() => errMsg.remove(), 8000);
        }
    } finally {
        clearTimeout(timeoutId);
        stopOrbWordCycle();

        // Rendering lives in `finally` so the preview state is UNCONDITIONAL.
        // Whether the analysis returned, errored, or timed out, the visitor ends
        // up looking at a plausible app rather than at an apology. On the failure
        // path `extracted` is still {}; AppConfigFallback normalises the missing
        // industry to 'other' and produces something coherent anyway.
        if (usePreview && myToken === _analysisToken) {
            _previewLatencyMs = Date.now() - startedAt;
            completeLoadingSteps(() => {
                if (myToken !== _analysisToken) return;
                if (renderHeroPreview(extracted, prompt)) {
                    showHeroState('hero-preview-state');
                } else {
                    // Last resort: the preview modules themselves are broken or
                    // absent. Fall back to the old confirm state rather than
                    // stranding them on a blank card.
                    showHeroState('hero-confirm-state');
                    window.Analytics?.track('hero_config_fallback', { reason: 'render_failed' });
                }
            });
        }
    }
}

// Confirm extracted data and redirect to signup
function handleConfirmAndSignup() {
    const businessName = document.getElementById('extracted-name')?.value?.trim() || '';
    const industry = document.getElementById('extracted-industry')?.value || '';
    const customerCount = document.getElementById('extracted-customers')?.value || '';
    const location = document.getElementById('extracted-location')?.value?.trim() || '';
    const websiteUrl = document.getElementById('extracted-website')?.value?.trim() || '';

    if (typeof OnboardingStorage !== 'undefined') {
        // Save business details from confirmed extraction
        OnboardingStorage.setBusinessDetails({
            businessName: businessName,
            businessType: industry,
            customerCount: customerCount,
            websiteUrl: websiteUrl,
            location: location
        });

        // Save context
        OnboardingStorage.setBusinessContext({
            industry: industry,
            goals: [],
            painPoints: []
        });

        // Carry the exact config the visitor was just shown through to signup, so
        // OnboardingSave creates THAT app rather than rebuilding a different one
        // from scratch. Without this the person who was shown a deep-teal med-spa
        // app signs up and lands on a purple one, which is a worse outcome than
        // never having shown them a preview at all.
        //
        // setAppConfig overwrites rather than deep-merges — see onboarding-storage.js.
        if (_previewConfig && OnboardingStorage.setAppConfig) {
            OnboardingStorage.setAppConfig(_previewConfig);
        }

        // Run local keyword recommendations as fallback
        const prompt = OnboardingStorage.get()?.businessPrompt || '';
        if (prompt && typeof AIRecommendations !== 'undefined') {
            const recommendations = AIRecommendations.getRecommendations(prompt, { industry });
            OnboardingStorage.setRecommendations(recommendations);
            recommendations.forEach(rec => OnboardingStorage.addTemplate(rec.id));
        }
    }

    // Cache analysis result so signup page's BusinessAnalysis module picks it up
    try {
        const lang = document.documentElement.lang || 'en';
        const cacheKey = `royalty_signup_analysis_${lang}`;
        if (_analysisResult) {
            localStorage.setItem(cacheKey, JSON.stringify({
                status: 'complete',
                analysis: _analysisResult,
                timestamp: Date.now()
            }));
        } else {
            localStorage.setItem(cacheKey, JSON.stringify({
                status: 'pending',
                timestamp: Date.now()
            }));
        }
    } catch (e) { /* ignore */ }

    // The conversion moment. This is a hard navigation into /app, which used to
    // be a completely untracked surface — the funnel went dark right here.
    window.Analytics?.track('hero_confirmed_signup', {
        industry: industry || null,
        has_location: !!location,
        has_website: !!websiteUrl,
        analysis_succeeded: !!_analysisResult
    });

    // withAttribution carries this visit's source (?src=) to the signup page,
    // which stores it on the account. A code redirect clicks no link, so the
    // delegated listener in js/analytics.js can't add it here.
    // A paid plan picked earlier on Pricing (app/signup.html stores it in sessionStorage) rides
    // along, so the account records it and the dashboard can offer that plan's trial.
    let pickedPlan = '';
    try { pickedPlan = (sessionStorage.getItem('royalty_plan_intent') || '').toLowerCase(); } catch (e) { /* private mode */ }
    const signupUrl = '/app/signup.html?onboarding=true'
        + (['starter', 'growth', 'scale'].includes(pickedPlan) ? '&plan=' + pickedPlan : '');
    window.location.href = window.Analytics?.withAttribution ? window.Analytics.withAttribution(signupUrl) : signupUrl;
}

// Add shake animation for validation
const shakeStyle = document.createElement('style');
shakeStyle.textContent = `
    @keyframes shake {
        0%, 100% { transform: translateX(0); }
        25% { transform: translateX(-8px); }
        75% { transform: translateX(8px); }
    }
    .shake {
        animation: shake 0.3s ease-in-out;
        border-color: #ef4444 !important;
    }
`;
document.head.appendChild(shakeStyle);

// ===== Scroll to Top Button =====
(function() {
    const scrollBtn = document.getElementById('scroll-to-top');
    if (!scrollBtn) return;

    window.addEventListener('scroll', function() {
        if (window.scrollY > 300) {
            scrollBtn.classList.add('visible');
        } else {
            scrollBtn.classList.remove('visible');
        }
    }, { passive: true });

    scrollBtn.addEventListener('click', function() {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
})();
