/** Server-verified Firebase login; only HttpOnly session cookies authenticate APIs. */
(function () {
    if (typeof window.fetch === 'function' && !window._billingAuthFetchInstalled) {
        const originalFetch = window.fetch.bind(window);
        window.fetch = async function (input, init) {
            const response = await originalFetch(input, init);
            try {
                const url = new URL(input && input.url || input, window.location.href);
                if (response.status === 401 && url.origin === window.location.origin && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/auth/')) {
                    window.dispatchEvent(new Event('billing-session-expired'));
                }
            } catch (e) {}
            return response;
        };
        window._billingAuthFetchInstalled = true;
    }
    window.AuthModule = {
        authNow() { return Date.now() + (this._authClockOffset || 0); },
        async authRequest(path, body) {
            const response = await fetch('/api/auth/' + path, {
                credentials: 'same-origin', cache: 'no-store',
                ...(body !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw Object.assign(new Error(result.error || 'Login service unavailable'), { status: response.status });
            return result;
        },
        applyAuthSession(result) {
            this._authClockOffset = Number(result.serverTime || Date.now()) - Date.now();
            this.sessionExpiresAt = result.expiresAt;
            this.adminExpiresAt = result.adminExpiresAt || 0;
            if (result.idleMinutes) this.authIdleMinutes = Number(result.idleMinutes);
            else if (!this.authIdleMinutes) this.authIdleMinutes = 5;
            this.isPortalUnlocked = true;
            this.isAdminElevated = this.adminExpiresAt > this.authNow();
            this.isAdminUnlocked = this.isAdminElevated;
            this.initPortalWatchdog();
            this.updateAuthCountdown();
        },
        async restorePortalSession() {
            try {
                this.applyAuthSession(await this.authRequest('session'));
                return true;
            } catch (e) {
                this.isPortalUnlocked = false;
                if (e.status !== 401) this.portalPasswordError = 'Unable to connect to the login service. Check your connection and try again.';
                return false;
            } finally {
                this.authReady = true;
                try { sessionStorage.removeItem('billing_portal_unlocked'); } catch (e) {}
            }
        },
        async verifyPortalPassword() {
            if (this.authBusy) return;
            this.authBusy = true;
            this.portalPasswordError = '';
            try {
                this.applyAuthSession(await this.authRequest('login', { password: this.portalPasswordInput }));
                this.portalPasswordInput = '';
                this.showPortalPasswordText = false;
                await this.preparePortalWorkspace();
            } catch (e) {
                this.portalPasswordError = e.message || 'Login failed. Please try again.';
            } finally { this.authBusy = false; }
        },
        async preparePortalWorkspace() {
            this.initPortalWatchdog();
            // Re-login keeps the loaded bill and unsynced quantities in memory.
            if (this.workspaceReady) return;
            if (this._workspacePromise) return this._workspacePromise;
            this.workspaceLoading = true;
            this._isLoading = true;
            this._workspacePromise = (async () => {
                try {
                    await this.initializeWorkspace();
                    this.workspaceReady = true;
                    await this.$nextTick();
                } catch (e) {
                    this.portalPasswordError = e.message || 'Unable to open the saved bill. Please try again.';
                } finally {
                    this.workspaceLoading = false;
                    this._workspacePromise = null;
                    const splash = document.getElementById('bootSplash');
                    if (typeof window.dismissBillingSplash === 'function') window.dismissBillingSplash();
                    else if (splash) splash.classList.add('hide');
                }
            })();
            return this._workspacePromise;
        },
        async forgotPortalPassword() {
            if (this.resetBusy) return;
            this.resetBusy = true;
            this.passwordResetMessage = '';
            this.portalPasswordError = '';
            try {
                const result = await this.authRequest('forgot-password', {});
                this.passwordResetMessage = result.message;
            } catch (e) {
                this.portalPasswordError = e.message || 'Unable to send the reset email. Please try again.';
            } finally { this.resetBusy = false; }
        },
        lockPortalLocally() {
            if (this.isPortalUnlocked) {
                try { this.saveToStorage(); } catch (e) {}
                try {
                    if (typeof this.showToast === 'function') {
                        const mins = Number(this.authIdleMinutes) || 5;
                        this.showToast(mins + ' minutes of inactivity: your work was saved and the session was signed out.', 'info');
                    }
                } catch (e) {}
            }
            this.isPortalUnlocked = false;
            this.isAdminElevated = false;
            this.isAdminUnlocked = false;
            this.sessionExpiresAt = 0;
            this.adminExpiresAt = 0;
            this.adminElevatedSecondsLeft = 0;
            this.showAdminModal = false;
            this.showAddSapWoModal = false;
            this.showNewBillModal = false;
            this.showSavedBillsModal = false;
            this.showContractorModal = false;
            this.showAddMaterialModal = false;
            this.showPsAddMaterialModal = false;
            this.showSapItemManagerModal = false;
            this.showNutBoltModal = false;
            this.showConcretingModal = false;
            this.showGDriveModal = false;
            this.showSapMasterModal = false;
            this.showRecoColumnModal = false;
            this.showOldRecoModal = false;
            this.showActivityExcelPreviewModal = false;
            this.dailyProgressModal = '';
            this.adminPendingCallback = null;
            this.adminPasswordInput = '';
            this.portalPasswordInput = '';
            this.showAdminPasswordText = false;
            this.showPortalPasswordText = false;
            this.inactivitySecondsLeft = 0;
            if (this._adminElevatedTimer) clearTimeout(this._adminElevatedTimer);
            try { sessionStorage.removeItem('billing_portal_unlocked'); } catch (e) {}
        },
        async logoutPortal() {
            if (this.authBusy) return;
            this.authBusy = true;
            try {
                this.saveToStorage();
                await this.syncToMongoNow({ manual: false });
            } catch (e) {}
            try { await this.authRequest('logout', {}); } catch (e) {}
            this.lockPortalLocally();
            this.authBusy = false;
            this.showToast('Portal locked. Your work is retained on this device.', 'info');
        },
        openAdminModal(callback) {
            this.showAddSapWoModal = false;
            this.dailyProgressModal = '';
            this.adminPendingCallback = typeof callback === 'function' ? callback : null;
            this.adminPasswordInput = '';
            this.adminPasswordError = '';
            this.showAdminPasswordText = false;
            this.showAdminModal = true;
            this.$nextTick(() => { const input = document.getElementById('adminPasswordModalInput'); if (input) input.focus(); });
        },
        closeAdminModal() {
            this.showAdminModal = false;
            this.adminPendingCallback = null;
            this.adminPasswordInput = '';
            this.adminPasswordError = '';
            this.showAdminPasswordText = false;
        },
        async verifyAdminPassword() {
            if (this.authBusy) return;
            this.authBusy = true;
            this.adminPasswordError = '';
            try {
                this.applyAuthSession(await this.authRequest('admin', { password: this.adminPasswordInput }));
                this.adminPasswordInput = '';
                this.showAdminPasswordText = false;
                this.showAdminModal = false;
                const callback = this.adminPendingCallback;
                this.adminPendingCallback = null;
                this.showToast('Admin access verified.', '✅');
                if (typeof callback === 'function') callback();
                if (typeof this.retryPendingContractorMappings === 'function') await this.retryPendingContractorMappings();
            } catch (e) {
                this.adminPasswordError = e.message || 'Admin verification failed.';
            } finally { this.authBusy = false; }
        },
        startAdminElevatedTimer() { this.updateAuthCountdown(); },
        async lockAdminMode() {
            this.isAdminElevated = false;
            this.isAdminUnlocked = false;
            this.adminExpiresAt = 0;
            this.adminPendingCallback = null;
            try { await this.authRequest('admin/lock', {}); } catch (e) {}
        },
        onUserChipClick() {
            if (this.isAdminElevated) this.lockAdminMode();
            else this.openAdminModal();
        },
        checkAdminElevated(callback) {
            if (this.isPortalUnlocked && this.isAdminElevated && this.adminExpiresAt > this.authNow()) {
                return true;
            }
            this.openAdminModal(callback);
            return false;
        },
        checkAdminAccess(callback) { return this.checkAdminElevated(callback); },
        formatTimerDisplay(seconds) {
            const total = Math.max(0, Math.floor(Number(seconds) || 0));
            const hours = Math.floor(total / 3600);
            const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
            const secs = String(total % 60).padStart(2, '0');
            return hours > 0 ? hours + ':' + minutes + ':' + secs : minutes + ':' + secs;
        },
        expirePortalSession() {
            if (!this.isPortalUnlocked) return;
            this.lockPortalLocally();
            if (typeof this.authRequest === 'function') {
                Promise.resolve(this.authRequest('logout', {})).catch(() => {});
            }
        },
        updateAuthCountdown() {
            if (!this.isPortalUnlocked) return;
            const remainingMs = Number(this.sessionExpiresAt || 0) - this.authNow();
            this.inactivitySecondsLeft = Number.isFinite(remainingMs) ? Math.max(0, Math.ceil(remainingMs / 1000)) : 0;
            const adminRemainingMs = Number(this.adminExpiresAt || 0) - this.authNow();
            this.adminElevatedSecondsLeft = Number.isFinite(adminRemainingMs) ? Math.max(0, Math.ceil(adminRemainingMs / 1000)) : 0;
            if (this.adminElevatedSecondsLeft <= 0) { this.isAdminElevated = false; this.isAdminUnlocked = false; }
            if (this.inactivitySecondsLeft <= 0) this.expirePortalSession();
        },
        onUserActivity() {
            if (!this.isPortalUnlocked) return;
            // Never resurrect an expired session if a throttled/sleeping tab wakes up on mouse/key input.
            if (!this.sessionExpiresAt || this.authNow() >= this.sessionExpiresAt) {
                this.updateAuthCountdown();
                return;
            }
            // Instantly reset the inactivity countdown on user interaction
            const idleSec = (Number(this.authIdleMinutes) || 5) * 60;
            this.sessionExpiresAt = this.authNow() + idleSec * 1000;
            this.inactivitySecondsLeft = idleSec;
            this.recordPortalActivity();
        },
        async recordPortalActivity() {
            if (!this.isPortalUnlocked || this.authNow() >= this.sessionExpiresAt) { this.updateAuthCountdown(); return; }
            if (this._authTouchPending || Date.now() - (this._authLastTouch || 0) < 20000) return;
            this._authTouchPending = true;
            this._authLastTouch = Date.now();
            try { this.applyAuthSession(await this.authRequest('activity', {})); }
            catch (e) { if (e.status === 401) this.lockPortalLocally(); }
            finally { this._authTouchPending = false; }
        },
        initPortalWatchdog() {
            if (this._authWatchdogInstalled) return;
            this._authWatchdogInstalled = true;
            ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'].forEach(event => {
                window.addEventListener(event, () => this.onUserActivity(), { passive: true });
            });
            window.addEventListener('billing-session-expired', () => this.lockPortalLocally());
            document.addEventListener('visibilitychange', () => this.updateAuthCountdown());
            window.addEventListener('focus', () => this.updateAuthCountdown());
            if (this._countdownTicker) clearInterval(this._countdownTicker);
            this._countdownTicker = setInterval(() => this.updateAuthCountdown(), 1000);
            this.updateAuthCountdown();
        }
    };
})();
