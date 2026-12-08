// Integrated popup and run_dialog functionality

// ========== Configuration and State ==========
let config = {};
let previousJobUrl = ''; // ^http.*/job/.*/ 패턴과 정확히 match되는 이전 URL 저장
let previousBuildUrl = ''; // ^http.*/job/.*/[0-9]+/ 패턴의 정확히 match되는 이전 URL 저장
const NODE_MENU_TOGGLE_STORAGE_KEY = 'nodeMenuViewBySite';

// Save URL visit history to storage
async function saveUrlVisit(url) {
  if (!url || !url.includes('jenkins')) return;
  
  try {
    // Normalize URL: Remove build numbers, console, etc. Keep only up to /job/jobname
    let normalizedUrl = url;
    
    // Pattern: http://~/job/jobname/12345/... or /console -> keep only http://~/job/jobname
    const jobMatch = url.match(/^(https?:\/\/.+?\/job\/[^\/]+)/);
    if (jobMatch) {
      normalizedUrl = jobMatch[1] + '/';
    }
    
    const result = await chrome.storage.local.get(['urlHistory']);
    let urlHistory = result.urlHistory || {};
    
    // Check if URL is in the last 5 entries
    const entries = Object.entries(urlHistory);
    entries.sort((a, b) => b[1].lastVisit - a[1].lastVisit);
    const recentUrls = entries.slice(0, 5).map(([url]) => url);
    
    if (recentUrls.includes(normalizedUrl)) {
      console.log('URL already in recent 5, skipping:', normalizedUrl);
      return;
    }
    
    // 기존 방문 횟수 증가 또는 새로 추가
    if (urlHistory[normalizedUrl]) {
      urlHistory[normalizedUrl].count++;
      urlHistory[normalizedUrl].lastVisit = Date.now();
    } else {
      urlHistory[normalizedUrl] = {
        count: 1,
        firstVisit: Date.now(),
        lastVisit: Date.now()
      };
    }
    
    // 최근 90개만 유지 (가장 최근 방문 기준)
    const allEntries = Object.entries(urlHistory);
    if (allEntries.length > 90) {
      allEntries.sort((a, b) => b[1].lastVisit - a[1].lastVisit);
      urlHistory = Object.fromEntries(allEntries.slice(0, 90));
    }
    
    await chrome.storage.local.set({ urlHistory });
    console.log('URL visit saved:', normalizedUrl, 'count:', urlHistory[normalizedUrl].count);
  } catch (error) {
    console.error('Failed to save URL visit:', error);
  }
}

// Default parameters text for run dialog
const DEFAULT_PARAMS = `ACTION=remove_history
PARAM1=http://vjenkins.rge.com/job/11.automigration_downSrcMig/
PARAM2=0-11`;

// Default parameters text for the compare button (job config compare)
const COMPARE_DEFAULT_PARAMS = `ACTION=compare_jobconfig
PARAM1=http://vjenkins.rge.com/job/job_A/
PARAM2=http://vjenkins.rge.com/job/job_B/
FilterOut=""`;

// compare dialog의 Usage (backslash를 그대로 보여주기 위해 String.raw 사용)
const COMPARE_USAGE = String.raw`ACTION=compare_jobconfig
PARAM1=http://vjenkins.lge.com/jenkins06/job/job_A/         #비교할 page A
PARAM2=http://vjenkins.lge.com/jenkins06/job/job_B/         #비교할 page B
FilterOut="^\d{2}:\d{2}:\d{2} "                             #Regexp (비우면 미적용)

# PARAM: job / build / node URL(view/folder 경로 포함)은 compare 화면의 drop-down에서 고른 항목의 URL로 변경하여 비교
#        (job: config(default)|json|xml|python, build: consoleText(default)|console|consoleFull|Time|parameters|injectedEnvVars(pipeline은 flowGraphTable)|rebuild, node: config(default)|log|systemInfo)
#        그 외 URL(다른 site 등)은 입력한 URL 자체의 본문을 비교 (config 외에는 Save 불가)
# FilterOut: 각 줄(line)에서 regexp에 일치하는 모든 부분을 지우고 비교. 일치한 부분만 다른 줄은 diff로 보지 않음 (화면에는 원본 표시)
#   JavaScript regexp, 여러 패턴은 | 로 연결, 줄 단위라 ^ 는 각 줄의 시작
#   ex: "^\d{2}:\d{2}:\d{2} "                  줄 앞의 시각       (13:17:25 Running as SYSTEM)
#   ex: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}"  줄 중간의 날짜+시각 (built at 2026-07-02 19:12:25)
#   ex: "#\d+"                                 build 번호         (Started by upstream #1234)
#   ex: "\d+\.\d+\.\d+\.\d+"                   IP 주소            (VP6_COM_BUILD_10.158.11.125)
#   ex: "\s+$"                                 줄 끝 공백
#   ex: "^\d{2}:\d{2}:\d{2} |#\d+"             첫번째/세번째 동시 적용 (A|B 로 연결)`;

// Parse "KEY=VALUE" lines into an object (first '=' splits key and value)
function parseParamLines(text) {
  const result = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex > 0) {
      result[trimmed.substring(0, eqIndex).trim()] = trimmed.substring(eqIndex + 1).trim();
    }
  }
  return result;
}

// ========== Detect Mode: Popup or Run Dialog ==========
const urlParams = new URLSearchParams(window.location.search);
let baseUrl = decodeURIComponent(urlParams.get('url') || '');
const runButton = urlParams.get('button'); // run button name (e.g., 'remove-his', 'copy_job')
const pageUrl = urlParams.get('pageUrl') || ''; // Current page URL before opening dialog (keep encoded)
const isRunDialogMode = !!baseUrl; // Run dialog mode if URL parameter exists

// Convert https to http (force http)
if (baseUrl && baseUrl.startsWith('https://')) {
  baseUrl = baseUrl.replace(/^https:\/\//i, 'http://');
}

console.log('Mode:', isRunDialogMode ? 'Run Dialog' : 'Popup');
console.log('Base URL:', baseUrl);

// ========== Array Cycling Support ==========

// Get the next value from an array, cycling through indices stored in chrome.storage
async function getNextArrayValue(sectionName, itemName, values) {
  const storageKey = `cycle_${sectionName}_${itemName}`;
  const result = await chrome.storage.local.get([storageKey]);
  const currentIndex = result[storageKey] || 0;
  const value = values[currentIndex];
  const nextIndex = (currentIndex + 1) % values.length;
  await chrome.storage.local.set({ [storageKey]: nextIndex });
  return value;
}

// Resolve a value - if it's a string starting with "function/", handle as internal function
// Returns { type: 'url', url: '...' } or { type: 'function', name: '...' }
function resolveValueType(value) {
  if (typeof value === 'string') {
    if (value.startsWith('function/')) {
      return { type: 'function', name: value.substring('function/'.length) };
    } else if (value.startsWith('fuction/')) {
      return { type: 'function', name: value.substring('fuction/'.length) };
    }
  }
  return { type: 'url', url: value };
}

// Handle internal function calls from popup
async function handleInternalFunction(funcName, openInNewTab = false) {
  const server = getSelectedServer();
  const siteUrl = server ? config.sites[server] : null;

  if (funcName === 'label') {
    // Open label_page.html
    if (!siteUrl) {
      console.error('No server selected for function/label');
      return;
    }
    const labelPageUrl = chrome.runtime.getURL(
      `label_page.html?server=${encodeURIComponent(server)}&site=${encodeURIComponent(siteUrl)}`
    );
    openUrl(labelPageUrl, openInNewTab);
  } else if (funcName === 'report' || funcName === 'z-report') {
    // Send message to content script to generate z-report
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs.length > 0) {
        chrome.tabs.sendMessage(tabs[0].id, { type: 'triggerZReport' }, (response) => {
          if (chrome.runtime.lastError) {
            console.error('Failed to trigger z-report:', chrome.runtime.lastError.message);
          }
        });
      }
    });
  } else if (funcName === 'downConfig' || funcName === 'downloadConfig') {
    // Send message to content script to download config.xml
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs.length > 0) {
        chrome.tabs.sendMessage(tabs[0].id, { type: 'triggerDownConfig' }, (response) => {
          if (chrome.runtime.lastError) {
            console.error('Failed to trigger downConfig:', chrome.runtime.lastError.message);
          }
        });
      }
    });
  } else {
    console.warn('Unknown internal function:', funcName);
  }
}

// ========== Popup Functions ==========

// Generate version string: v년도.날짜시간분
function generateVersion() {
  const now = new Date();
  const year = now.getFullYear().toString().slice(-2);
  const month = (now.getMonth() + 1).toString();
  const day = now.getDate().toString();
  const hour = now.getHours().toString().padStart(2, '0');
  const minute = now.getMinutes();
  const minuteStr = minute.toString().padStart(2, '0');

  return `v${year}.${month}${day}${hour}${minuteStr}`;
}

// Display version info
function displayVersion() {
  const versionElement = document.getElementById('versionInfo');
  if (versionElement) {
    versionElement.textContent = generateVersion();
  }
}

// Load configuration
async function loadConfig() {
  try {
    // Try to load user config from storage first (as text to preserve order)
    const result = await chrome.storage.local.get(['userConfigText']);

    if (result.userConfigText) {
      config = JSON.parse(result.userConfigText);
      console.log('Config loaded from storage (user settings)');
    } else {
      // Fallback to config.default file
      console.log('userConfigText not found in storage, loading config.default');
      const defaultResponse = await fetch('config.default');
      const defaultText = await defaultResponse.text();
      config = JSON.parse(defaultText);

      // Save the default config as userConfigText in storage
      await chrome.storage.local.set({ userConfigText: defaultText });
      console.log('Config loaded from config.default and saved to storage as userConfigText');
    }

    // 라디오 버튼 생성 (await로 완료 대기)
    await createRadioButtons();

    // config의 순서대로 버튼 생성 (sites 제외)
    createButtonsInOrder();

  } catch (error) {
    console.error('Failed to load config:', error);
  }
}

// config의 순서대로 버튼 생성
function createButtonsInOrder() {
  const buttonGrid = document.getElementById('buttonGrid');
  if (!buttonGrid) return;

  buttonGrid.innerHTML = ''; // 기존 내용 제거

  // config 객체를 순회하면서 sites를 제외한 항목들을 순서대로 처리
  for (const [sectionName, sectionData] of Object.entries(config)) {
    if (sectionName === 'sites') continue; // sites는 이미 라디오 버튼으로 처리됨

    console.log(`Creating buttons for section: ${sectionName}`);

    if (sectionName === 'menus') {
      createSectionButtons(sectionData, 'menu-btn', sectionName, (menuName, menuPath, openInNewTab) => {
        handleMenuClick(menuName, menuPath, sectionName, openInNewTab);
      });
    } else if (sectionName === 'run') {
      createSectionButtons(sectionData, 'run-btn', sectionName, (runName, runPath, openInNewTab) => {
        handleRunClick(runPath, runName, openInNewTab);
      }, '▶ ');
    } else if (sectionName === 'job') {
      createSectionButtons(sectionData, 'job-btn', sectionName, (jobName, jobPath, openInNewTab) => {
        handleJobClick(jobPath, sectionName, jobName, openInNewTab);
      });
    } else if (sectionName === 'custom') {
      // custom은 URL에 따라 클래스가 다름
      for (const [customName, customValue] of Object.entries(sectionData)) {
        const button = document.createElement('button');
        // Check the first URL for styling (handle both string and array)
        const firstUrl = Array.isArray(customValue) ? customValue[0] : customValue;
        if (firstUrl.toLowerCase().includes('jenkins')) {
          button.className = 'action-btn jenkins-btn';
        } else {
          button.className = 'action-btn custom-btn';
        }
        button.dataset.action = customName;
        button.textContent = customName;
        addButtonClickHandlers(button, async (openInNewTab) => {
          const value = Array.isArray(customValue)
            ? await getNextArrayValue(sectionName, customName, customValue)
            : customValue;
          const resolved = resolveValueType(value);
          if (resolved.type === 'function') {
            await handleInternalFunction(resolved.name, openInNewTab);
          } else {
            handleCustomClick(resolved.url, openInNewTab);
          }
        });
        buttonGrid.appendChild(button);
      }
    }
  }
}

// 섹션별 버튼 생성 헬퍼 함수 (배열 순환 지원)
function createSectionButtons(sectionData, className, sectionName, clickHandler, prefix = '') {
  const buttonGrid = document.getElementById('buttonGrid');

  for (const [name, pathOrArray] of Object.entries(sectionData)) {
    const button = document.createElement('button');
    button.className = `action-btn ${className}`;
    button.dataset.action = name;
    button.textContent = prefix + name;
    // run."wide-width": 값은 기본 확장 카테고리(wide_width.js). 버튼은 현재 화면의 확장/축소를 토글한다.
    if (sectionName === 'run' && name === 'wide-width') {
      button.addEventListener('click', toggleWideWidth);
      buttonGrid.appendChild(button);
      continue;
    }
    addButtonClickHandlers(button, async (openInNewTab) => {
      const value = Array.isArray(pathOrArray)
        ? await getNextArrayValue(sectionName, name, pathOrArray)
        : pathOrArray;
      const resolved = resolveValueType(value);
      if (resolved.type === 'function') {
        await handleInternalFunction(resolved.name, openInNewTab);
      } else {
        clickHandler(name, resolved.url, openInNewTab);
      }
    });
    buttonGrid.appendChild(button);
  }
}

// config의 sites로부터 라디오 버튼 생성
async function createRadioButtons() {
  const radioGroup = document.getElementById('radioGroup');
  if (!radioGroup) return;

  radioGroup.innerHTML = ''; // 기존 내용 제거

  const sites = config.sites;
  if (!sites) {
    console.error('Sites not found in config');
    return;
  }

  // 현재 활성화된 탭의 URL 가져오기 (pageUrl이 없을 경우)
  let currentTabUrl = '';
  if (pageUrl) {
    currentTabUrl = decodeURIComponent(pageUrl);
    console.log('Current page URL (from param):', currentTabUrl);
  } else {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tabs && tabs.length > 0) {
        currentTabUrl = tabs[0].url || '';
        console.log('Current tab URL:', currentTabUrl);
      }
    } catch (error) {
      console.error('Failed to get current tab URL:', error);
    }
  }

  // URL 방문 기록 저장
  if (currentTabUrl) {
    await saveUrlVisit(currentTabUrl);
  }

  // 현재 URL과 매치되는 site 찾기 (프로토콜 무시)
  let matchedSite = null;
  for (const [siteName, siteUrl] of Object.entries(sites)) {
    if (currentTabUrl) {
      // 프로토콜을 제거하고 비교 (http:// 또는 https://)
      const normalizedCurrentUrl = currentTabUrl.replace(/^https?:\/\//, '');
      const normalizedSiteUrl = siteUrl.replace(/^https?:\/\//, '');
      
      if (normalizedCurrentUrl.startsWith(normalizedSiteUrl)) {
        matchedSite = siteName;
        console.log('Matched site from URL:', matchedSite, '(', siteUrl, ')');
        break;
      }
    }
  }

  // 저장된 site 불러오기 (URL 매치가 없을 경우 fallback)
  const result = await chrome.storage.local.get(['selectedSite']);
  const savedSite = result.selectedSite;
  console.log('Saved site:', savedSite);

  // 선택 우선순위: 1) URL 매치 2) 저장된 site 3) 첫 번째 항목
  const siteToSelect = matchedSite || savedSite;

  let isFirst = true;
  for (const [siteName, siteUrl] of Object.entries(sites)) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    const span = document.createElement('span');

    input.type = 'radio';
    input.name = 'server';
    input.value = siteName;

    // 우선순위에 따라 선택
    if (siteToSelect) {
      input.checked = (siteName === siteToSelect);
    } else if (isFirst) {
      input.checked = true;
      isFirst = false;
    }

    span.textContent = siteName;

    label.appendChild(input);
    label.appendChild(document.createTextNode(' '));
    label.appendChild(span);

    radioGroup.appendChild(label);
  }
}

// Get currently selected server
function getSelectedServer() {
  const radio = document.querySelector('input[name="server"]:checked');
  return radio ? radio.value : null;
}

function addButtonClickHandlers(button, handler) {
  button.addEventListener('click', () => handler(false));
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    handler(true);
  });
}

function openUrl(url, openInNewTab = false, tabId) {
  if (openInNewTab) {
    chrome.tabs.create({ url, active: true });
  } else if (tabId !== undefined) {
    chrome.tabs.update(tabId, { url });
  } else {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      chrome.tabs.update(tabs[0].id, { url });
    });
  }
}

// handleMenuClick handles menu button click
async function handleMenuClick(menuName, menuPath, sectionName, openInNewTab = false) {
  const server = getSelectedServer();

  if (!server) {
    console.error('No server selected');
    return;
  }

  const siteUrl = config.sites[server];
  if (!siteUrl) {
    console.error('Server URL not found:', server);
    return;
  }

  const url = `${siteUrl}/${menuPath}`;

  console.log('Opening URL:', url);

  openUrl(url, openInNewTab);
}

// Handle run button click (파라미터 입력 다이얼로그 열기)
async function handleRunClick(runUrl, buttonName, openInNewTab = false) {
  // Get current page URL before opening dialog
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentPageUrl = tabs && tabs.length > 0 ? tabs[0].url : '';

  // Encode parameters for URL
  const encodedUrl = encodeURIComponent(runUrl);
  const encodedButton = encodeURIComponent(buttonName);
  const encodedPageUrl = encodeURIComponent(currentPageUrl);
  const dialogUrl = `run_dialog.html?url=${encodedUrl}&button=${encodedButton}&pageUrl=${encodedPageUrl}`;

  if (openInNewTab) {
    openUrl(chrome.runtime.getURL(dialogUrl), true);
    window.close();
    return;
  }

  // Open dialog window (search는 Usage & Result 영역이 있어 더 높게 연다)
  chrome.windows.create({
    url: dialogUrl,
    type: 'popup',
    width: 1040,
    height: findActionModule(runUrl) || buttonName === 'compare' ? 640 : 450,
    left: 300,
    top: 200
  });

  window.close();
}

// wide-width 버튼: 현재 탭(configure / Build History 화면)의 폭 확장/축소를 토글한다 (wide_width.js)
async function toggleWideWidth() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tabs && tabs.length > 0) {
    try {
      await chrome.tabs.sendMessage(tabs[0].id, { type: 'toggleWideWidth' });
    } catch (error) {
      console.error('Failed to toggle wide width:', error.message);
    }
  }
  window.close();
}

// Handle custom button click (직접 URL로 이동)
function handleCustomClick(customUrl, openInNewTab = false) {
  console.log('Opening custom URL:', customUrl);

  // URL에 'jenkins'가 포함되어 있으면 sites 항목과 비교하여 라디오 버튼 선택
  if (customUrl.toLowerCase().includes('jenkins')) {
    const sites = config.sites;
    if (sites) {
      for (const [siteName, siteUrl] of Object.entries(sites)) {
        if (customUrl.includes(siteUrl)) {
          const radioButton = document.querySelector(`input[name="server"][value="${siteName}"]`);
          if (radioButton) {
            radioButton.checked = true;
            chrome.storage.local.set({ selectedSite: siteName });
            break;
          }
        }
      }
    }
  }

  // Open URL in current tab
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0) {
      console.error('No active tab found!');
      return;
    }

    const currentUrl = tabs[0].url;
    let targetUrl = customUrl;

    openUrl(targetUrl, openInNewTab, tabs[0].id);
  });
}

// Handle job button click (현재 URL 분석 후 경로 추가)
function handleJobClick(jobPath, sectionName, jobName, openInNewTab = false) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const currentUrl = tabs[0].url;
    let newUrl = '';
    let baseUrl = '';

    // 현재 URL이 .*/job/.*/[0-9]+/.* 패턴인지 확인 (build URL)
    if (/.*\/job\/[^\/]+\/\d+\/.*/.test(currentUrl)) {
      // 현재 URL이 이전 build_url을 포함하고 있는지 확인
      if (previousBuildUrl && currentUrl.includes(previousBuildUrl)) {
        baseUrl = previousBuildUrl;
      } else {
        const match = currentUrl.match(/^(https?:\/\/.*\/job\/[^\/]+\/\d+\/)/);
        if (match) {
          baseUrl = match[1];
          previousBuildUrl = baseUrl;
        } else {
          console.error('Failed to extract build URL pattern');
          return;
        }
      }

      // jobPath에서 lastBuild/ 제거하고 추가
      const pathWithoutLastBuild = jobPath.replace(/^lastBuild\//, '');
      newUrl = baseUrl + pathWithoutLastBuild;
    }
    // 현재 URL이 .*/job/.*/[0-9]+/.* 패턴이 아닌 경우 (job URL)
    else {
      // 현재 URL이 이전 job_url을 포함하고 있는지 확인
      if (previousJobUrl && currentUrl.includes(previousJobUrl)) {
        baseUrl = previousJobUrl;
      } else {
        const match = currentUrl.match(/^(https?:\/\/.*\/job\/[^\/]+\/)/);
        if (match) {
          baseUrl = match[1];
          previousJobUrl = baseUrl;
        } else {
          console.error('Failed to extract job URL pattern');
          return;
        }
      }

      // jobPath 추가 (lastBuild 포함)
      newUrl = baseUrl + jobPath;
    }

    console.log('Opening new URL:', newUrl);
    openUrl(newUrl, openInNewTab, tabs[0].id);
  });
}

// ========== Run Dialog Functions ==========

// Load saved parameters or use default
async function loadParameters() {
  const storageKey = `run_cmd_${runButton}`;

  try {
    const result = await chrome.storage.local.get([storageKey]);
    if (result[storageKey]) {
      // compare: FilterOut 추가 전에 저장된 값에는 기본 FilterOut=""를 덧붙인다
      if (runButton === 'compare' && !/^FilterOut=/m.test(result[storageKey])) {
        return result[storageKey].replace(/\s*$/, '\nFilterOut=""');
      }
      return result[storageKey];
    }
  } catch (error) {
    console.error('Failed to load parameters:', error);
  }

  return runButton === 'compare' ? COMPARE_DEFAULT_PARAMS : DEFAULT_PARAMS;
}

// Save parameters to storage
async function saveParameters(params) {
  const storageKey = `run_cmd_${runButton}`;

  try {
    await chrome.storage.local.set({ [storageKey]: params });
    console.log('Parameters saved:', storageKey);
  } catch (error) {
    console.error('Failed to save parameters:', error);
  }
}

// Initialize run dialog
async function initializeRunDialog() {
  const previousTextarea = document.getElementById('previousParams');
  const textarea = document.getElementById('paramsInput');

  // Load saved parameters
  const savedParams = await loadParameters();
  previousTextarea.value = savedParams;

  // compare: search dialog와 같은 layout (Enter Parameters + Usage & Result)
  if (runButton === 'compare') {
    document.body.classList.add('search-mode');
    document.getElementById('previousParamsTitle').style.display = 'none';
    previousTextarea.style.display = 'none';
    document.getElementById('searchResult').innerHTML = `<pre class="usage">${JobSearch.escapeHtml(COMPARE_USAGE)}</pre>`;
  }

  // Check if current page URL matches any configured site and update PARAM1
  let updatedParams = savedParams;
  if (pageUrl && config.sites) {
    const normalizeUrl = (url) => url.replace(/^https?:\/\//, '');
    const normalizedCurrentUrl = normalizeUrl(pageUrl);

    // Find matching site
    const matchedSite = Object.entries(config.sites).find(([_, siteUrl]) =>
      normalizedCurrentUrl.includes(normalizeUrl(siteUrl))
    );

    if (matchedSite) {
      updatedParams = savedParams.replace(/^(PARAM1=)(.*)$/m, `$1${pageUrl}`);
    }
  }

  // Display in Enter Parameters
  textarea.value = updatedParams;
  textarea.focus();

  // Run button click handler
  document.getElementById('runBtn').addEventListener('click', async () => {
    const paramsText = textarea.value.trim();

    // ACTION=compare_jobconfig: job을 trigger하지 않고 compare page를 새 tab에서 연다 (baseUrl은 사용하지 않음)
    const compareParams = parseParamLines(paramsText);
    if (compareParams.ACTION === 'compare_jobconfig') {
      if (!compareParams.PARAM1 || !compareParams.PARAM2) {
        alert('PARAM1, PARAM2에 비교할 job URL을 입력하세요.');
        return;
      }
      try {
        await saveParameters(paramsText);
        const dialogWindow = await chrome.windows.getCurrent();
        const targetWindow = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
        if (targetWindow.id === undefined) {
          throw new Error('일반 브라우저 창을 찾을 수 없습니다.');
        }
        // FilterOut="regexp": 줄 단위로 일치하는 부분을 비교에서 제외 (따옴표는 제거)
        const filterOut = (compareParams.FilterOut || '').replace(/^"(.*)"$/, '$1');
        if (filterOut) {
          try { new RegExp(filterOut, 'g'); } catch (e) { alert('FilterOut regexp 오류: ' + e.message); return; }
        }
        const compareUrl = chrome.runtime.getURL(
          `compare_page.html?p1=${encodeURIComponent(compareParams.PARAM1)}&p2=${encodeURIComponent(compareParams.PARAM2)}` +
          (filterOut ? `&f=${encodeURIComponent(filterOut)}` : '')
        );
        await chrome.tabs.create({ windowId: targetWindow.id, url: compareUrl, active: true });
        await chrome.windows.update(targetWindow.id, { focused: true });
        await chrome.windows.remove(dialogWindow.id);
      } catch (error) {
        console.error('Failed to open compare page:', error);
        alert('compare page를 열지 못했습니다: ' + error.message);
      }
      return;
    }

    if (!baseUrl) {
      alert('Base URL is missing!');
      return;
    }

    // Parse parameters from textarea (each line should be KEY=VALUE format)
    const lines = paramsText.split('\n').filter(line => line.trim());
    const params = [];

    for (const line of lines) {
      const trimmedLine = line.trim();
      if (trimmedLine && trimmedLine.includes('=')) {
        const eqIndex = trimmedLine.indexOf('=');
        const key = trimmedLine.substring(0, eqIndex).trim();
        const value = trimmedLine.substring(eqIndex + 1).trim();

        // Encode the value to prevent URL parsing issues
        const encodedValue = encodeURIComponent(value);
        params.push(`${key}=${encodedValue}`);
      }
    }

    // Build final URL
    let finalUrl = baseUrl;
    if (params.length > 0) {
      // Check if baseUrl already has query parameters
      const separator = baseUrl.includes('?') ? '&' : '?';
      finalUrl = baseUrl + separator + params.join('&');
    }

    // Convert https to http in final URL (force http - replace all occurrences)
    finalUrl = finalUrl.replace(/https:\/\//gi, 'http://');

    // Save parameters before executing
    await saveParameters(paramsText);

    // Get current popup window ID
    const currentWindow = await chrome.windows.getCurrent();
    const popupWindowId = currentWindow.id;

    // Create new tab with URL (active: true to make it visible)
    try {
      const tab = await chrome.tabs.create({ url: finalUrl, active: true });
      console.log('Tab created successfully:', tab.id, 'URL:', finalUrl);

      // Close this popup window after 2 seconds
      setTimeout(() => {
        chrome.windows.remove(popupWindowId, () => {
          if (chrome.runtime.lastError) {
            console.error('Failed to close window:', chrome.runtime.lastError);
          }
        });
      }, 2000);
    } catch (error) {
      console.error('Failed to create tab:', error);
      alert('Failed to create tab: ' + error.message);
    }
  });

  // Cancel button click handler
  document.getElementById('cancelBtn').addEventListener('click', () => {
    window.close();
  });

  // Enter key handler (Ctrl+Enter to run)
  textarea.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      document.getElementById('runBtn').click();
    }
  });
}

// Execute 시점에 일반 browser window에서 active인 tab의 URL (dialog가 열린 뒤 tab을 바꿨을 수 있으므로 열 때 전달된 pageUrl 대신 사용).
// 조회할 수 없으면 pageUrl로 대체한다.
async function getActiveTabUrl() {
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    if (tab && tab.url) return tab.url;
  } catch (error) {
    console.error('Failed to get active tab URL:', error);
  }
  return pageUrl;
}

// run 값(Config/Log/Name | RemoveHistory | job)에 해당하는 action module (없으면 null)
function findActionModule(value) {
  return [JobSearch, JobRemoveHistory, JobTrigger].find(m => m.isAction(value)) || null;
}

// Initialize search dialog (run 값이 Config/Log/Name인 경우)
// job을 trigger하지 않고 현재 page(view/folder/job)를 대상으로 직접 검색해 결과를 Usage & Result에 표시한다.
async function initializeSearchDialog() {
  const actionModule = findActionModule(baseUrl);
  const textarea = document.getElementById('paramsInput');
  const result = document.getElementById('searchResult');
  const runBtn = document.getElementById('runBtn');

  document.body.classList.add('search-mode');
  document.getElementById('previousParamsTitle').style.display = 'none';
  document.getElementById('previousParams').style.display = 'none';

  // 이전 검색 조건이 있으면 그대로 복원, 없으면 default
  const storageKey = `run_cmd_${runButton}`;
  const saved = (await chrome.storage.local.get([storageKey]))[storageKey];
  textarea.value = saved && actionModule.isAction(actionModule.parseParams(saved).action) ? saved : actionModule.defaultParams(baseUrl);
  textarea.focus();
  result.innerHTML = `<pre class="usage">${JobSearch.escapeHtml(actionModule.USAGE)}</pre>`;

  // 결과가 영역보다 길어지면 window를 화면 최대 높이로 한 번 확장한다
  let expanded = false;
  const expandIfOverflow = async () => {
    if (expanded || result.scrollHeight <= result.clientHeight) return;
    expanded = true;
    const win = await chrome.windows.getCurrent();
    await chrome.windows.update(win.id, { top: screen.availTop, height: screen.availHeight });
  };

  // 결과 link는 일반 browser window의 새 tab으로 연다
  result.addEventListener('click', async (e) => {
    const link = e.target.closest('a[href]');
    if (!link) return;
    e.preventDefault();
    const targetWindow = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    await chrome.tabs.create({ windowId: targetWindow.id, url: link.href, active: true });
  });

  const stopBtn = document.getElementById('stopBtn');
  let controller = null; // 실행 중인 작업의 AbortController (없으면 null)
  let running = null;

  runBtn.addEventListener('click', async () => {
    await chrome.storage.local.set({ [storageKey]: textarea.value });
    const params = actionModule.parseParams(textarea.value);
    result.innerHTML = '<div class="status"></div><div class="hits"></div><div class="errors"></div>';
    const status = result.querySelector('.status');
    const hits = result.querySelector('.hits');
    const errors = result.querySelector('.errors');
    controller = new AbortController();
    const ui = {
      signal: controller.signal,
      status: (text) => { status.textContent = text; },
      info: (text) => {
        errors.insertAdjacentHTML('beforeend', `<div class="status">${JobSearch.escapeHtml(text)}</div>`);
      },
      confirm: (text) => window.confirm(text),
      hit: (html) => { hits.insertAdjacentHTML('beforeend', html); expandIfOverflow(); },
      // 나중에 내용을 바꿀 수 있는 한 줄 (job 실행 상태 표시용)
      line: (html) => {
        const el = document.createElement('div');
        el.className = 'job-row';
        el.innerHTML = html;
        hits.appendChild(el);
        expandIfOverflow();
        return { set: (newHtml) => { el.innerHTML = newHtml; } };
      },
      error: (text) => {
        errors.insertAdjacentHTML('beforeend', `<div class="error">${JobSearch.escapeHtml(text)}</div>`);
        expandIfOverflow();
      }
    };

    runBtn.disabled = true;
    stopBtn.style.display = actionModule.STOPPABLE ? '' : 'none';
    running = (async () => {
      try {
        await actionModule.run(params, await getActiveTabUrl(), ui);
      } catch (error) {
        console.error('Search failed:', error);
        ui.error(error.message);
      }
    })();

    await running;
    stopBtn.style.display = 'none';
    stopBtn.disabled = false;
    runBtn.disabled = false;
    controller = null;
    running = null;
  });

  stopBtn.addEventListener('click', () => {
    if (!controller) return;
    stopBtn.disabled = true;
    controller.abort();
  });

  // 중단 가능한 작업이 실행 중이면 먼저 중단(실행 예정/queue/실행 중 job)한 뒤 닫는다
  document.getElementById('cancelBtn').addEventListener('click', async () => {
    if (controller && actionModule.STOPPABLE) {
      controller.abort();
      await running;
    }
    window.close();
  });

  textarea.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      runBtn.click();
    }
  });
}

// ========== Initialize Based on Mode ==========
document.addEventListener('DOMContentLoaded', async () => {
  if (isRunDialogMode) {
    // Run Dialog Mode
    console.log('Initializing Run Dialog Mode');
    document.body.classList.add('run-dialog-mode');
    document.getElementById('runDialogContent').style.display = 'flex';
    document.querySelector('.popup-window').style.display = 'none';

    // Load config for sites information
    await loadConfig();

    if (findActionModule(baseUrl)) {
      await initializeSearchDialog();
    } else {
      await initializeRunDialog();
    }
  } else {
    // Popup Mode
    console.log('Initializing Popup Mode');
    displayVersion();
    document.getElementById('helpBtn').addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('help_page.html') });
    });
    await loadConfig();

    // 라디오 버튼 변경 이벤트 리스너는 동적으로 생성된 후에 추가
    setTimeout(() => {
      document.querySelectorAll('input[name="server"]').forEach(radio => {
        radio.addEventListener('change', () => {
          console.log('Server changed to:', radio.value);
          // 선택한 site를 storage에 저장
          chrome.storage.local.set({ selectedSite: radio.value }, () => {
            console.log('Saved selected site:', radio.value);
          });
        });
      });
    }, 100);

    // 이미 선택된 jenkins 라디오 버튼을 다시 click하면 해당 Jenkins main page를 현재 tab에서 연다.
    // click 시점에는 checked가 이미 true이므로 pointerdown 시점의 선택 상태를 기록해 둔다.
    const radioGroup = document.getElementById('radioGroup');
    let wasChecked = false;

    radioGroup.addEventListener('pointerdown', (e) => {
      const input = e.target.closest('label')?.querySelector('input[name="server"]');
      wasChecked = !!(input && input.checked);
    }, true);

    radioGroup.addEventListener('click', (e) => {
      // label click은 input으로 synthetic click이 한 번 더 전달되므로 input의 click만 처리
      if (!e.target.matches('input[name="server"]')) return;
      const reclicked = wasChecked;
      wasChecked = false;
      const siteUrl = config.sites && config.sites[e.target.value];
      if (reclicked && siteUrl) {
        openUrl(siteUrl);
      }
    });
  }
});
