(function () {
  function init({ elements = {}, modal, management, isDemoMode = false }) {
    const el = (key, id) => elements[key] ?? (typeof document !== 'undefined' ? document.getElementById?.(id) : undefined);
    const onboardingModal = el('onboardingModal', 'onboarding-modal');
    const btnStartLedger = el('btnStartLedger', 'btn-start-ledger');
    const btnSwitchLedger = el('btnSwitchLedger', 'btn-onboarding-switch-ledger');
    const ledgerSelect = el('ledgerSelect', 'ledger-select');
    let dismissed = false;

    modal.bindAccessible(onboardingModal);

    btnStartLedger?.addEventListener('click', () => {
      dismissed = true;
      modal.close(onboardingModal);
      window.requestAnimationFrame(() => management.openMembersPanel());
    });

    btnSwitchLedger?.addEventListener('click', () => {
      dismissed = true;
      modal.close(onboardingModal);
      ledgerSelect?.focus();
    });

    function showIfEmpty(state) {
      const isEmptyLedger = Array.isArray(state?.events) && state.events.length === 0;
      if (isDemoMode || dismissed || !isEmptyLedger) return false;
      if (!onboardingModal.classList.contains('active')) modal.open(onboardingModal, btnStartLedger);
      return true;
    }

    return { showIfEmpty };
  }

  window.FundOnboarding = { init };
})();
