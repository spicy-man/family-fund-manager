/**
 * 前端核心应用控制逻辑 (app.js)
 * 升级版：支持美元 (USD - $) 记账及完全动态家庭成员管理 (无上限)
 */

document.addEventListener('DOMContentLoaded', () => {
  const welcomeMessages = window.FundDemoMode?.enabled ? [
    window.FundDemoMode.sandbox ? 'Explore the Sandbox' : 'Explore the Demo'
  ] : [
    'Hello, Investor',
    'Welcome Back, Investor',
    'Good to See You',
    'Ready for Today?',
    'Your Portfolio Awaits',
    'Nice to Have You Back',
    'A Fresh View, Investor'
  ];
  const welcomeMessage = document.getElementById('welcome-message');
  let previousWelcome = null;
  try {
    previousWelcome = sessionStorage.getItem('lastWelcomeMessage');
  } catch (_error) {
    // The greeting can still rotate when browser storage is unavailable.
  }
  const availableWelcomeMessages = welcomeMessages.length === 1 ? welcomeMessages
    : welcomeMessages.filter(message => message !== previousWelcome);
  const nextWelcome = availableWelcomeMessages[Math.floor(Math.random() * availableWelcomeMessages.length)];

  if (welcomeMessage && nextWelcome) {
    welcomeMessage.textContent = nextWelcome;
    try {
      sessionStorage.setItem('lastWelcomeMessage', nextWelcome);
    } catch (_error) {
      // Keep the selected greeting without persisting it.
    }
  }

  const {
    isDarkTheme,
    getAvatarText,
    getMemberAvatarColor,
    escapeHtml,
    formatMoney,
    createChartGradient,
    getSeriesColors,
    hexToRgba
  } = window.FundUiUtils;
  const { open: openModal, close: closeModal } = window.FundModal;
  const { getLatestValuationDate } = window.FundDateTime;

  const notifications = window.FundNotifications.create({ escapeHtml });
  const { showToast, showSubmissionSuccess } = notifications;

  // --- 全局状态 ---
  let appState = null;
  let dataLoadSequence = 0;
  let membersList = [];
  let activeTimeSlice = 'YTD';
  let navTrendChart = null;
  let memberAllocationChart = null;
  let renderTrendStats = null;
  let hasPromptedGpSetup = false;
  let onboardingController = null;
  let formController = null;
  let disposalTrial = null;
  let memberEditor = null;
  let ledgerActions = null;
  const memberStatement = window.FundMemberStatementController.create({
    getState: () => appState, getMembers: () => membersList,
    modal: window.FundModal, ui: window.FundUiUtils, showToast
  });

  // --- DOM 元素定义 ---
  const $ = id => document.getElementById(id);
  const elSystemTime = $('system-time');
  const themeBtns = document.querySelectorAll('[data-theme-btn]');
  const themeSelectorGroup = document.querySelector('.theme-selector-group');
  const elFundTotalNav = $('fund-total-nav');
  const elFundTotalShares = $('fund-total-shares');
  const elFundNavPerShare = $('fund-nav-per-share');
  const elNavIndicator = $('nav-indicator');
  const elFundActiveProfitRate = $('fund-active-profit-rate');
  const elFundActiveProfitRateSub = $('fund-active-profit-rate-sub');
  const elMembersGridContainer = $('members-grid-container');
  const elTxMember = $('tx-member');
  const filterMember = $('filter-member');
  const filterType = $('filter-type');
  const ledgerTbody = $('ledger-tbody');
  const chkCompNav = $('chk-comp-nav');
  const chkCompAssets = $('chk-comp-assets');
  const chkCompSp500 = $('chk-comp-sp500');
  const chkCompNdx = $('chk-comp-ndx');
  const chkCompCustom = $('chk-comp-custom');
  const chkCompCustom2 = $('chk-comp-custom-2');
  const elTrendStatsGrid = $('trend-stats-grid');
  const operationTabs = document.querySelector('.operation-tabs');
  const operationPanel = document.querySelector('.operations-panel');
  const formTransaction = $('form-transaction');
  const formValuation = $('form-valuation');
  const formTransfer = $('form-transfer');
  const formSettlement = $('form-settlement');
  const txDate = $('tx-date');
  const valDate = $('val-date');
  const tfDate = $('tf-date');
  const settleDate = $('settle-date');
  const tfFromMember = $('tf-from-member');
  const tfToMember = $('tf-to-member');
  const settleGp = $('settle-gp');
  const editMember = $('edit-member');
  const editFromMember = $('edit-from-member');
  const editToMember = $('edit-to-member');
  const inputCnhRate = $('input-cnh-rate');
  const memberModal = $('member-modal');

  const { switchTo: switchOperationView, animateChange: animateOperationChange } = window.FundOperationPanel.create({
    panel: operationPanel,
    tabs: operationTabs,
    forms: [formTransaction, formValuation, formTransfer, formSettlement],
    segmentedControl: window.FundSegmentedControl
  });

  const themeController = window.FundTheme.create({
    buttons: themeBtns,
    group: themeSelectorGroup,
    segmentedControl: window.FundSegmentedControl,
    onApply: updateChartsColors,
    onSelect: (_theme, button) => showToast(`已切换至 ${button.textContent.trim()} 模式`, 'success')
  });
  const checkIfDark = () => themeController.isDark();
  const settingsController = window.FundSettingsController.create({ showToast });

  // --- 初始化运行 ---
  window.FundDateTime.startClock(elSystemTime);
  themeController.init();
  settingsController.init();
  const resetDefaultDates = () => window.FundDateTime.setDefaultDates({
    transactionDate: txDate,
    valuationDate: valDate,
    transferDate: tfDate,
    settlementDate: settleDate
  });
  resetDefaultDates();
  window.FundCustomSelect?.init();
  initControllers();
  loadAllData();
  loadTickerAthData();
  setInterval(loadTickerAthData, 5 * 60 * 1000);

  // --- 业务控制器初始化 ---
  function initControllers() {
    disposalTrial = window.FundDisposalTrial.init({ api: Api, formatMoney, animateOperationChange });
    formController = window.FundTransactionController.init({
      api: Api,
      submission: window.FundSubmission,
      getPreviewToken: prefix => disposalTrial.token(prefix),
      resetDefaultDates,
      loadAllData,
      showToast,
      showSubmissionSuccess,
      closeModal,
      getLatestValuationDate,
      formatMoney
    });

    memberEditor = window.FundMemberEditor.create({
      api: Api,
      getMembers: () => membersList,
      setMembers: value => { membersList = value; },
      getState: () => appState,
      checkIfDark,
      loadAllData,
      showToast,
      ui: { escapeHtml, getAvatarText, getMemberAvatarColor }
    });
    ledgerActions = window.FundLedgerActions.create({
      api: Api,
      getState: () => appState,
      loadAllData,
      notifications,
      modal: window.FundModal,
      customSelect: window.FundCustomSelect,
      prepareEdit: formController.prepareEdit,
      getLatestValuationDate,
      formatMoney
    });

    const managementController = window.FundManagementController.init({
      api: Api,
      modal: window.FundModal,
      loadAllData,
      renderMembersEditorList: () => memberEditor.render(),
      showToast
    });
    onboardingController = window.FundOnboarding.init({
      modal: window.FundModal,
      management: managementController,
      isDemoMode: window.FundDemoMode?.enabled === true
    });

    window.FundMetricDetails.bind($('active-return-card'), $('return-details-modal'), $('btn-close-return-details'));
    window.FundMetricDetails.bind($('assets-details-card'), $('assets-details-popover'), $('btn-close-assets-details'));
    window.FundMetricDetails.bind($('nav-details-card'), $('nav-details-popover'), $('btn-close-nav-details'));

    window.FundAppShell.init({
      saveMemberSettings: () => memberEditor.savePendingNames(),
      modal: window.FundModal,
      segmentedControl: window.FundSegmentedControl,
      navigation: window.FundNavigation,
      switchOperationView,
      formController,
      management: managementController,
      getAllocationChart: () => memberAllocationChart
    });

    window.FundSettlementController.init({
      api: Api,
      modal: window.FundModal,
      submission: window.FundSubmission,
      getMembers: () => membersList,
      getState: () => appState,
      loadAllData,
      showToast,
      showSubmissionSuccess,
      escapeHtml,
      formatMoney
    });
    window.FundChartControls.init({
      chartRenderer: window.FundChartRenderer,
      segmentedControl: window.FundSegmentedControl,
      renderLedger,
      renderCharts,
      getNavTrendChart: () => navTrendChart,
      getRenderTrendStats: () => renderTrendStats,
      setActiveTimeSlice: value => { activeTimeSlice = value; }
    });

    window.FundTickerConfig.init({
      api: Api,
      modal: window.FundModal,
      escapeHtml,
      showToast,
      loadTickerAthData
    });

    window.FundCustomBenchmark.init({
      api: Api,
      modal: window.FundModal,
      loadAllData,
      showToast
    });
  }

  function updateChartsColors(theme) {
    window.FundChartRenderer.updateTheme({
      theme,
      navTrendChart,
      memberAllocationChart,
      membersList,
      ui: { isDarkTheme, getMemberAvatarColor, createChartGradient, getSeriesColors, hexToRgba }
    });
  }

  // --- 数据拉取与主渲染控制 ---
  async function loadAllData() {
    const sequence = ++dataLoadSequence;
    disposalTrial?.invalidate();
    try {
      // 同时获取成员列表与基金状态
      const [loadedMembers, loadedState] = await Promise.all([Api.getMembers(), Api.getState()]);
      if (sequence !== dataLoadSequence) return null;
      membersList = loadedMembers;
      appState = loadedState;
      membersList = window.FundMemberRenderer.sortByFirstRecord(membersList, appState.events);
      window.FundCustomBenchmark.sync(
        [appState.settings?.customBenchmark || null, appState.settings?.customBenchmark2 || null],
        [
          appState.settings?.customBenchmarkCacheReady !== false,
          appState.settings?.customBenchmark2CacheReady !== false
        ]
      );

      // 更新动态下拉选项（出入金下拉 + 流水筛选下拉）
      populateDynamicSelectors();

      // 执行页面数据渲染
      renderDashboard();
      renderMembersGrid();
      memberStatement.sync();
      renderLedger();
      renderCharts();
      window.FundLedger?.restorePosition();
      const onboardingShown = onboardingController?.showIfEmpty(appState) === true;
      if (!onboardingShown && !hasPromptedGpSetup && membersList.length && !membersList.some(member => member.primaryGp)) {
        hasPromptedGpSetup = true;
        memberEditor.render();
        openModal(memberModal);
        showToast('请先在成员设置中指定主GP；同一成员可以同时选择LP和GP。', 'warning');
      }
      return appState;
    } catch (err) {
      if (sequence !== dataLoadSequence) return null;
      showToast('获取系统账务状态失败: ' + err.message, 'error');
      return null;
    }
  }

  // 动态构建下拉选择菜单（出入金登记、流水筛选、转让选择）
  function setSelectOptions(select, html, validIds, fallbackValue) {
    const previous = select.value;
    select.innerHTML = html;
    if (previous && validIds.has(previous)) select.value = previous;
    else if (fallbackValue !== undefined) select.value = fallbackValue;
  }

  function populateDynamicSelectors() {
    const lpMembers = membersList.filter(member => member.roles?.lp !== false);
    const allIds = new Set(membersList.map(m => m.id));
    const lpIds = new Set(lpMembers.map(m => m.id));
    const membersOptionsHtml = membersList.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('');

    setSelectOptions(elTxMember, lpMembers.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join(''), lpIds);
    setSelectOptions(tfFromMember, membersOptionsHtml, allIds, membersList[0]?.id);
    setSelectOptions(tfToMember, membersOptionsHtml, allIds, membersList[1]?.id);

    const settlementGps = membersList.filter(member => member.primaryGp);
    setSelectOptions(settleGp, settlementGps.map(member => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.name)}（主GP）</option>`).join(''),
      new Set(settlementGps.map(m => m.id)), settlementGps[0]?.id);

    setSelectOptions(editMember, membersOptionsHtml, allIds);
    setSelectOptions(editFromMember, membersOptionsHtml, allIds);
    setSelectOptions(editToMember, membersOptionsHtml, allIds);

    const savedFilterVal = filterMember.value;
    filterMember.innerHTML = `
      <option value="all">所有流水对象</option>
      ${membersOptionsHtml}
      <option value="system">系统/估值</option>
    `;
    if (savedFilterVal) filterMember.value = savedFilterVal;

    window.FundCustomSelect?.refresh();
  }

  // 1. 仪表盘指标渲染 (USD 币种重构 & CNH 人民币对比核算)
  let hasRenderedDashboardMetrics = false;
  function renderDashboard() {
    const s = appState.summary;
    const animateMetrics = !hasRenderedDashboardMetrics;

    // 自动更新汇率框数值（若当前没有被焦点选中）
    if (document.activeElement !== inputCnhRate) {
      inputCnhRate.value = s.cnhRate.toFixed(4);
    }

    window.FundCountUp.render(elFundNavPerShare, s.navPerShare, value => value.toFixed(4), animateMetrics);
    elFundNavPerShare.className = 'metric-value font-outfit privacy-sensitive';

    const latestValuationDate = appState.events
      .filter(event => event.type === 'valuation')
      .map(event => event.date)
      .sort()
      .at(-1);
    elNavIndicator.textContent = latestValuationDate
      ? `最后更新 ${latestValuationDate}`
      : '暂无估值更新';

    window.FundMetricDetails.render(appState.charts.navHistory);

    // Three-card overview: assets, NAV and the return on capital still managed.
    elFundTotalNav.innerHTML = `<span>$${formatMoney(s.totalNAV)}</span><span class="metric-inline metric-profit-inline ${s.profit >= 0 ? 'text-green' : 'text-magenta'}">${s.profit >= 0 ? '+' : ''}$${formatMoney(s.profit)}</span>`;
    window.FundCountUp.render(elFundTotalNav.firstElementChild, s.totalNAV, value => `$${formatMoney(value)}`, animateMetrics);
    const formatCnhTenThousands = amount => Number(amount / 10000).toLocaleString('zh-CN', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    });
    const compactCnhTotalNAV = `${formatCnhTenThousands(s.cnhTotalNAV)}万`;
    const compactCnhProfit = `${formatCnhTenThousands(Math.abs(s.cnhProfit))}万`;
    elFundTotalShares.innerHTML = `<span class="metric-sub-primary" title="人民币估值：¥${formatMoney(s.cnhTotalNAV)}">≈ ¥${compactCnhTotalNAV}</span><span class="metric-inline ${s.cnhProfit >= 0 ? 'text-green' : 'text-magenta'}" title="CNH收益（含汇率）：${s.cnhProfit >= 0 ? '+' : '-'}¥${formatMoney(Math.abs(s.cnhProfit))}">CNH收益（含汇率） ${s.cnhProfit >= 0 ? '+' : '-'}¥${compactCnhProfit}</span>`;
    elFundTotalShares.classList.add('privacy-sensitive');

    const activeRate = Number.isFinite(s.activeProfitRate) ? s.activeProfitRate : null;
    const cnhActiveRate = Number.isFinite(s.cnhActiveProfitRate) ? s.cnhActiveProfitRate : null;
    elFundActiveProfitRate.innerHTML = `<span>${activeRate === null ? '—' : `${activeRate > 0 ? '+' : ''}${activeRate.toFixed(2)}%`}</span>`;
    const activeRateTone = activeRate === null ? '' : activeRate > 0 ? ' text-green' : activeRate < 0 ? ' text-magenta' : '';
    elFundActiveProfitRate.className = `metric-value font-outfit privacy-sensitive${activeRateTone}`;
    window.FundCountUp.render(elFundActiveProfitRate.firstElementChild, activeRate,
      value => value === null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`, animateMetrics);
    hasRenderedDashboardMetrics = true;
    const cnhActiveRateText = cnhActiveRate === null
      ? '—'
      : `${cnhActiveRate >= 0 ? '+' : ''}${cnhActiveRate.toFixed(2)}%`;
    const cnhActiveRateClass = cnhActiveRate === null
      ? ''
      : cnhActiveRate >= 0 ? 'text-green' : 'text-magenta';
    elFundActiveProfitRateSub.innerHTML = `<span class="metric-inline" title="当前人民币估值相对尚未退出人民币本金的收益率，包含汇率变动影响"><span>CNH在管收益率（含汇率）</span><strong class="${cnhActiveRateClass}">${cnhActiveRateText}</strong></span>`;

    window.FundMetricDetails.renderSummaryDetails(s, { latestValuationDate, formatMoney });
  }

  // 2. 动态家庭成员资产网格渲染
  function renderMembersGrid() {
    return window.FundMemberRenderer.renderGrid({
      state: appState,
      members: membersList,
      elements: { grid: elMembersGridContainer },
      utils: { escapeHtml, formatMoney, getAvatarText, getMemberAvatarColor },
      isDark: checkIfDark()
    });
  }

  // 3. 历史账目表格流水渲染 (USD 币种重构)
  function renderLedger() {
    const result = window.FundLedgerRenderer.render({
      state: appState,
      members: membersList,
      elements: { filterMember, filterType, ledgerTbody },
      utils: { escapeHtml, formatMoney },
      onEdit: ledgerActions.edit,
      onDelete: ledgerActions.remove
    });
    ledgerActions.refreshPending();
    return result;
  }

  function renderCharts() {
    if (!appState) return;
    const rendered = window.FundChartRenderer.render({
      state: appState,
      members: membersList,
      settings: { activeTimeSlice, theme: themeController.get() },
      charts: { navTrendChart, memberAllocationChart },
      elements: { chkCompNav, chkCompAssets, chkCompSp500, chkCompNdx, chkCompCustom, chkCompCustom2, trendStatsGrid: elTrendStatsGrid },
      ui: { formatMoney, escapeHtml, isDarkTheme, createChartGradient, getSeriesColors, hexToRgba, getMemberAvatarColor }
    });
    navTrendChart = rendered.navTrendChart;
    memberAllocationChart = rendered.memberAllocationChart;
    renderTrendStats = rendered.renderTrendStats;
  }

  // 加载并渲染美股标的 ATH 历史及收盘价格回调数据
  async function loadTickerAthData() {
    return window.FundTickerPanel.load({
      container: $('ticker-ath-cards-container'),
      api: Api,
      ui: { escapeHtml }
    });
  }
});
