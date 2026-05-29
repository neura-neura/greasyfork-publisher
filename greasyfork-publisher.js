const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { AUTOMATION_DIR, LEGACY_AUTOMATION_DIR } = require('./automation-paths');

const EDGE_USER_DATA_DIR = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data');
const LEGACY_PROFILE_DIR = path.join(LEGACY_AUTOMATION_DIR, 'edge-greasyfork-profile');
const LEGACY_SESSION_PATH = path.join(LEGACY_AUTOMATION_DIR, 'greasyfork-session.json');
const NEW_SCRIPT_URL = 'https://greasyfork.org/en/script_versions/new';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 20 * 60 * 1000;
const SUBMIT_RESULT_TIMEOUT_MS = 2 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const args = {
    profile: 'default',
    script: null,
    additionalInfo: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];

    if (value === '--script') {
      args.script = argv[index + 1] || null;
      index += 1;
      continue;
    }

    if (value === '--additional-info') {
      args.additionalInfo = argv[index + 1] || null;
      index += 1;
      continue;
    }

    if (value === '--profile') {
      args.profile = argv[index + 1] || 'default';
      index += 1;
    }
  }

  if (!args.script) {
    throw new Error('Missing required argument: --script <path-to-userscript>');
  }

  return args;
}

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'script';
}

function resolveConfig(rawArgs) {
  const scriptPath = path.resolve(rawArgs.script);
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Userscript not found: ${scriptPath}`);
  }

  const scriptCode = fs.readFileSync(scriptPath, 'utf8');
  const metadata = parseUserscriptMetadata(scriptCode);
  const scriptSlug = slugify(path.basename(scriptPath, path.extname(scriptPath)));
  const profileSlug = slugify(rawArgs.profile);
  const additionalInfoPath = rawArgs.additionalInfo
    ? path.resolve(rawArgs.additionalInfo)
    : findDefaultAdditionalInfoPath(scriptPath);
  const profileDir = path.join(AUTOMATION_DIR, 'profiles', profileSlug);
  const profileSessionPath = path.join(AUTOMATION_DIR, 'sessions', `${profileSlug}.json`);
  const statusPath = path.join(AUTOMATION_DIR, 'status', `${scriptSlug}.json`);
  const commandPath = path.join(AUTOMATION_DIR, 'commands', `${scriptSlug}.txt`);

  return {
    scriptPath,
    scriptCode,
    scriptSlug,
    metadata,
    additionalInfoPath,
    profileSlug,
    profileDir,
    profileSessionPath,
    statusPath,
    commandPath,
  };
}

function parseUserscriptMetadata(code) {
  const blockMatch = code.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
  const metadata = {};

  if (!blockMatch) {
    return metadata;
  }

  const lines = blockMatch[1].split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*\/\/\s*@([^\s]+)\s+(.+?)\s*$/);
    if (!match) {
      continue;
    }

    const [, key, value] = match;
    if (!metadata[key]) {
      metadata[key] = value;
      continue;
    }

    if (!Array.isArray(metadata[key])) {
      metadata[key] = [metadata[key]];
    }

    metadata[key].push(value);
  }

  return metadata;
}

function findDefaultAdditionalInfoPath(scriptPath) {
  const directory = path.dirname(scriptPath);
  const baseName = path.basename(scriptPath, path.extname(scriptPath));
  const candidates = [
    path.join(directory, `${baseName}.greasyfork.md`),
    path.join(directory, `${baseName}.README.md`),
    path.join(directory, `${baseName}.readme.md`),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function buildAdditionalInfoMarkdown(metadata) {
  const name = metadata.name || 'Userscript';
  const description =
    metadata.description || 'A userscript published through the reusable Greasy Fork automation flow.';
  const homepageUrl = metadata.homepageURL || metadata.homepage || metadata.namespace || '';
  const supportUrl = metadata.supportURL || '';
  const version = metadata.version || 'Unspecified';
  const matches = Array.isArray(metadata.match) ? metadata.match : metadata.match ? [metadata.match] : [];

  const lines = [
    '## Overview',
    '',
    description,
    '',
    '## Script Info',
    '',
    `- Name: ${name}`,
    `- Version: ${version}`,
  ];

  if (matches.length > 0) {
    lines.push(`- Match patterns: ${matches.join(', ')}`);
  }

  if (homepageUrl) {
    lines.push(`- Homepage: ${homepageUrl}`);
  }

  if (supportUrl) {
    lines.push(`- Support: ${supportUrl}`);
  }

  lines.push(
    '',
    '## Notes',
    '',
    '- This page was prepared automatically and can be customized with a companion `.greasyfork.md` file.'
  );

  return lines.join('\n');
}

function ensureDir(pathToCreate) {
  fs.mkdirSync(pathToCreate, { recursive: true });
}

function migrateLegacyAutomationDir() {
  if (!fs.existsSync(LEGACY_AUTOMATION_DIR) || fs.existsSync(AUTOMATION_DIR)) {
    return;
  }

  ensureDir(path.dirname(AUTOMATION_DIR));
  fs.cpSync(LEGACY_AUTOMATION_DIR, AUTOMATION_DIR, { recursive: true });
}

function writeStatus(config, status) {
  ensureDir(path.dirname(config.statusPath));
  fs.writeFileSync(
    config.statusPath,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        scriptPath: config.scriptPath,
        scriptSlug: config.scriptSlug,
        profile: config.profileSlug,
        commandPath: config.commandPath,
        ...status,
      },
      null,
      2
    ),
    'utf8'
  );
}

function copyFileIfPresent(sourceRoot, targetRoot, relativePath) {
  const source = path.join(sourceRoot, relativePath);
  if (!fs.existsSync(source)) {
    return;
  }

  const target = path.join(targetRoot, relativePath);
  ensureDir(path.dirname(target));
  try {
    fs.copyFileSync(source, target);
  } catch (error) {
    if (error && error.code === 'EBUSY') {
      return;
    }
    throw error;
  }
}

function bootstrapPersistentProfile(config) {
  if (fs.existsSync(config.profileDir)) {
    return;
  }

  if (fs.existsSync(LEGACY_PROFILE_DIR)) {
    ensureDir(path.dirname(config.profileDir));
    fs.cpSync(LEGACY_PROFILE_DIR, config.profileDir, { recursive: true });
    return;
  }

  ensureDir(config.profileDir);

  const filesToCopy = [
    'Local State',
    'Default\\Preferences',
    'Default\\Secure Preferences',
    'Default\\Cookies',
    'Default\\Cookies-journal',
    'Default\\Network\\Cookies',
    'Default\\Network\\Cookies-journal',
    'Default\\Web Data',
    'Default\\Login Data',
    'Default\\History',
  ];

  for (const relativePath of filesToCopy) {
    copyFileIfPresent(EDGE_USER_DATA_DIR, config.profileDir, relativePath);
  }
}

function readStoredSession(config) {
  if (!fs.existsSync(config.profileSessionPath) && fs.existsSync(LEGACY_SESSION_PATH)) {
    ensureDir(path.dirname(config.profileSessionPath));
    fs.copyFileSync(LEGACY_SESSION_PATH, config.profileSessionPath);
  }

  if (!fs.existsSync(config.profileSessionPath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(config.profileSessionPath, 'utf8'));
  } catch {
    return null;
  }
}

async function restoreStoredSession(config, context, page) {
  const session = readStoredSession(config);
  if (!session) {
    return;
  }

  if (Array.isArray(session.cookies) && session.cookies.length > 0) {
    await context.addCookies(session.cookies).catch(() => {});
  }

  if (Array.isArray(session.origins) && session.origins.length > 0) {
    await page.addInitScript((origins) => {
      const currentOrigin = window.location.origin;
      const matchingOrigin = origins.find((origin) => origin.origin === currentOrigin);
      if (!matchingOrigin || !Array.isArray(matchingOrigin.localStorage)) {
        return;
      }

      for (const entry of matchingOrigin.localStorage) {
        try {
          window.localStorage.setItem(entry.name, entry.value);
        } catch {
          // Ignore browser-side storage errors.
        }
      }
    }, session.origins).catch(() => {});
  }
}

async function saveSessionState(config, context) {
  ensureDir(path.dirname(config.profileSessionPath));
  const storageState = await context.storageState();
  fs.writeFileSync(
    config.profileSessionPath,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        ...storageState,
      },
      null,
      2
    ),
    'utf8'
  );
}

async function gotoWithRetries(page, url, attempts = 3) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('ERR_ABORTED') || attempt === attempts) {
        throw error;
      }
      await sleep(1000);
    }
  }

  throw lastError;
}

async function hasCodeField(page) {
  return (await page.locator('textarea[name="script_version[code]"]').count()) > 0;
}

async function waitForCodeField(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await hasCodeField(page)) {
      return true;
    }
    await sleep(1000);
  }
  return false;
}

async function ensureNewScriptPage(config, page) {
  await gotoWithRetries(page, NEW_SCRIPT_URL);

  if (await hasCodeField(page)) {
    return;
  }

  writeStatus(config, {
    state: 'login_required',
    message: 'Greasy Fork needs a valid session. Log in once in the opened browser window.',
    url: page.url(),
  });

  const start = Date.now();
  while (Date.now() - start < LOGIN_TIMEOUT_MS) {
    await sleep(1500);

    const currentUrl = page.url();
    if (!currentUrl.includes('/users/sign_in')) {
      await gotoWithRetries(page, NEW_SCRIPT_URL).catch(() => {});
      if (await hasCodeField(page)) {
        return;
      }
    }
  }

  throw new Error('Timed out waiting for Greasy Fork login.');
}

function getAdditionalInfo(config) {
  if (config.additionalInfoPath && fs.existsSync(config.additionalInfoPath)) {
    return fs.readFileSync(config.additionalInfoPath, 'utf8');
  }

  return buildAdditionalInfoMarkdown(config.metadata);
}

async function fillForm(config, page) {
  const visible = await waitForCodeField(page, 60000);
  if (!visible) {
    throw new Error('Timed out waiting for the Greasy Fork new script form.');
  }

  const codeField = page.locator('textarea[name="script_version[code]"]');
  await codeField.fill(config.scriptCode);
  await page.evaluate((value) => {
    const element = document.querySelector('textarea[name="script_version[code]"]');
    if (!element) {
      return;
    }

    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, config.scriptCode);

  const codeState = await codeField.inputValue().catch(() => '');
  const normalizedCodeState = codeState.replace(/\r\n/g, '\n');
  const normalizedScriptCode = config.scriptCode.replace(/\r\n/g, '\n');
  if (!normalizedCodeState.includes('// ==UserScript==') || normalizedCodeState.length < normalizedScriptCode.length) {
    throw new Error('Userscript code could not be populated completely.');
  }
  await page.evaluate(() => {
    const element = document.querySelector('textarea[name="script_version[code]"]');
    if (!element) {
      return;
    }

    element.selectionStart = 0;
    element.selectionEnd = 0;
    element.scrollTop = 0;
    element.scrollIntoView({ block: 'center' });
  });

  const localeSelect = page.locator('select[name="script_version[localized_name_attributes][0][locale]"]');
  if ((await localeSelect.count()) > 0) {
    await localeSelect.selectOption('en').catch(() => {});
  }

  const visibleLocaleSelects = page.locator('select[name="locale"]');
  const visibleLocaleCount = await visibleLocaleSelects.count();
  for (let index = 0; index < visibleLocaleCount; index += 1) {
    await visibleLocaleSelects.nth(index).selectOption('en').catch(() => {});
  }

  const scriptLocaleSelect = page.locator('select[name="script[locale_id]"]');
  if ((await scriptLocaleSelect.count()) > 0) {
    const options = await scriptLocaleSelect.locator('option').evaluateAll((nodes) =>
      nodes.map((node) => ({ value: node.value, text: node.textContent || '' }))
    );
    const englishOption = options.find(
      (option) => /\(en\)/i.test(option.text) || /\bEnglish\b/i.test(option.text) || /\bIngl[eé]s\b/i.test(option.text)
    );
    if (englishOption) {
      await scriptLocaleSelect.selectOption(englishOption.value).catch(() => {});
    }
  }

  const additionalInfo = getAdditionalInfo(config);

  const markdownRadio = page.locator(
    'input[type="radio"][value="markdown"], input[type="radio"][id*="markdown"], input[type="radio"][name*="markup"][value*="markdown"]'
  );
  if ((await markdownRadio.count()) > 0) {
    await markdownRadio.first().check().catch(() => {});
  }

  const markupSelect = page.locator(
    'select[name*="additional_info_markup"], select[id*="additional-info"][id*="markup"], select[name*="markup_type"]'
  );
  if ((await markupSelect.count()) > 0) {
    const options = await markupSelect.locator('option').evaluateAll((nodes) =>
      nodes.map((node) => ({ value: node.value, text: node.textContent || '' }))
    );
    const markdownOption = options.find(
      (option) => /markdown/i.test(option.value) || /markdown/i.test(option.text)
    );
    if (markdownOption) {
      await markupSelect.selectOption(markdownOption.value).catch(() => {});
    }
  }

  const descriptionField = page.locator(
    [
      'textarea[name="script_version[additional_info]"]',
      'textarea[name="script_version[additional_info][0][attribute_value]"]',
      'textarea[name*="[additional_info]"]',
      'textarea[id*="additional-info"]',
      '.CodeMirror textarea',
      '.cm-content[contenteditable="true"]',
    ].join(', ')
  );

  if ((await descriptionField.count()) > 0) {
    const field = descriptionField.first();
    await field.fill(additionalInfo).catch(async () => {
      await field.click().catch(() => {});
      await page.keyboard.press('Control+A').catch(() => {});
      await page.keyboard.type(additionalInfo, { delay: 1 }).catch(() => {});
    });
  }

  await page.evaluate((value) => {
    const selectors = [
      'textarea[name="script_version[additional_info]"]',
      'textarea[name="script_version[additional_info][0][attribute_value]"]',
      'textarea[name*="[additional_info]"]',
      'textarea[id*="additional-info"]',
    ];

    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (!element) {
        continue;
      }

      element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const editable = document.querySelector('.cm-content[contenteditable="true"]');
    if (editable) {
      editable.textContent = value;
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }

    const visibleTextareas = Array.from(document.querySelectorAll('textarea')).filter((element) => {
      if (!(element instanceof HTMLTextAreaElement)) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });

    const candidate = visibleTextareas.find((element) => !/script_version\[code\]/.test(element.name)) || visibleTextareas.at(-1);
    if (candidate) {
      candidate.value = value;
      candidate.dispatchEvent(new Event('input', { bubbles: true }));
      candidate.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, additionalInfo);

  const contentState = await page.evaluate(() => {
    const selectors = [
      'textarea[name="script_version[additional_info]"]',
      'textarea[name*="[additional_info]"]',
      'textarea[id*="additional-info"]',
    ];

    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element && 'value' in element) {
        return String(element.value || '');
      }
    }

    const visibleTextareas = Array.from(document.querySelectorAll('textarea')).filter((element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });

    const candidate = visibleTextareas.find((element) => !/script_version\[code\]/.test(element.name)) || visibleTextareas.at(-1);
    if (candidate && 'value' in candidate) {
      return String(candidate.value || '');
    }

    const editable = document.querySelector('.cm-content[contenteditable="true"]');
    return editable ? String(editable.textContent || '') : '';
  });

  if (!contentState.trim()) {
    throw new Error('Additional information could not be populated.');
  }
}

async function clickVisibleSubmit(page) {
  const mainSubmit = page.locator(
    [
      'form[action*="/script_versions"] input[type="submit"][value="Post script"]',
      'form[action*="/script_versions"] input[type="submit"][value="Update script"]',
      'form[action*="/script_versions"] button[type="submit"]:has-text("Post script")',
      'form[action*="/script_versions"] button[type="submit"]:has-text("Update script")',
    ].join(', ')
  );

  if ((await mainSubmit.count()) > 0) {
    const target = mainSubmit.first();
    await target.scrollIntoViewIfNeeded().catch(() => {});
    await target.click();
    return;
  }

  const submitted = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('input[type="submit"], button[type="submit"]'));
    const visible = candidates.filter((element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });

    const scored = visible
      .map((element) => {
        const label = (element.textContent || element.getAttribute('value') || element.getAttribute('aria-label') || '').trim();
        let score = /publish|post|create|save|submit|publicar|guardar|crear/i.test(label) ? 10 : 0;
        if (/post script|update script/i.test(label)) {
          score += 100;
        }
        if (/localized additional info/i.test(label)) {
          score -= 100;
        }
        return { element, label, score };
      })
      .sort((left, right) => right.score - left.score);

    const target = scored[0]?.element || visible[visible.length - 1];
    if (!target) {
      return false;
    }

    target.click();
    return true;
  });

  if (!submitted) {
    throw new Error('No visible submit button was found.');
  }
}

function getPublicScriptUrl(url) {
  const match = String(url || '').match(
    /^https:\/\/greasyfork\.org\/(?:[^/]+\/)?scripts\/\d+(?:-[^/?#]+)?/i
  );
  return match ? match[0] : null;
}

async function getSubmitDiagnostics(page) {
  return page.evaluate(() => {
    function isVisible(element) {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }

    function textFrom(selector) {
      return Array.from(document.querySelectorAll(selector))
        .filter(isVisible)
        .map((element) => (element.innerText || element.textContent || '').trim())
        .filter(Boolean);
    }

    return {
      title: document.title,
      url: window.location.href,
      hasCodeField: Boolean(document.querySelector('textarea[name="script_version[code]"]')),
      errors: textFrom(
        [
          '#error_explanation',
          '#errorExplanation',
          '.field_with_errors',
          '.error',
          '.alert-error',
          '.alert-danger',
          '[role="alert"]',
        ].join(', ')
      ),
      notices: textFrom(
        [
          '.notice',
          '.flash',
          '.alert-success',
          '.success',
          '[role="status"]',
        ].join(', ')
      ),
    };
  });
}

async function waitForSubmissionResult(page) {
  const deadline = Date.now() + SUBMIT_RESULT_TIMEOUT_MS;
  let lastDiagnostics = null;

  while (Date.now() < deadline) {
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    const url = page.url();
    const publishedUrl = getPublicScriptUrl(url);
    const diagnostics = await getSubmitDiagnostics(page).catch(() => null);
    if (diagnostics) {
      lastDiagnostics = diagnostics;
    }

    if (publishedUrl) {
      return {
        publishedUrl,
        diagnostics,
      };
    }

    if (diagnostics?.errors?.length) {
      throw new Error(`Greasy Fork rejected the submission: ${diagnostics.errors.join(' | ')}`);
    }

    const noticeText = diagnostics?.notices?.join(' ') || '';
    if (/success|created|posted|published|guardado|creado|publicado/i.test(noticeText)) {
      return {
        publishedUrl: url,
        diagnostics,
      };
    }

    await sleep(1000);
  }

  const details = lastDiagnostics
    ? ` Last page title: ${lastDiagnostics.title || 'unknown'}. Last URL: ${lastDiagnostics.url || page.url()}.`
    : ` Last URL: ${page.url()}.`;
  throw new Error(`Greasy Fork submission was not confirmed within ${SUBMIT_RESULT_TIMEOUT_MS / 1000} seconds.${details}`);
}

async function waitForCommand(config, page) {
  writeStatus(config, {
    state: 'ready_to_submit',
    message: 'The Greasy Fork form is filled and waiting for submit or cancel.',
    url: page.url(),
  });

  ensureDir(path.dirname(config.commandPath));

  const start = Date.now();
  while (Date.now() - start < COMMAND_TIMEOUT_MS) {
    if (fs.existsSync(config.commandPath)) {
      const command = fs.readFileSync(config.commandPath, 'utf8').trim().toLowerCase();
      fs.unlinkSync(config.commandPath);

      if (command === 'submit') {
        await clickVisibleSubmit(page);
        const result = await waitForSubmissionResult(page);
        await saveSessionState(config, page.context());
        writeStatus(config, {
          state: 'submitted',
          message: 'The script was submitted and Greasy Fork showed a confirmed script page.',
          url: page.url(),
          publishedUrl: result.publishedUrl,
          pageTitle: result.diagnostics?.title || '',
        });
        return;
      }

      if (command === 'cancel') {
        writeStatus(config, {
          state: 'cancelled',
          message: 'Publishing to Greasy Fork was cancelled.',
          url: page.url(),
        });
        return;
      }
    }

    await sleep(1000);
  }

  writeStatus(config, {
    state: 'timeout',
    message: 'Timed out waiting for submit or cancel.',
    url: page.url(),
  });
}

async function main() {
  migrateLegacyAutomationDir();
  ensureDir(AUTOMATION_DIR);
  const config = resolveConfig(parseArgs(process.argv.slice(2)));

  if (fs.existsSync(config.commandPath)) {
    fs.unlinkSync(config.commandPath);
  }

  writeStatus(config, {
    state: 'starting',
    message: 'Launching the persistent Greasy Fork browser profile.',
  });

  bootstrapPersistentProfile(config);

  const context = await chromium.launchPersistentContext(config.profileDir, {
    channel: 'msedge',
    headless: false,
    viewport: { width: 1280, height: 900 },
    args: ['--profile-directory=Default'],
  });

  try {
    const page = context.pages()[0] || (await context.newPage());
    await restoreStoredSession(config, context, page);
    await ensureNewScriptPage(config, page);
    await saveSessionState(config, context);
    await fillForm(config, page);
    await waitForCommand(config, page);
  } finally {
    await context.close();
  }
}

main().catch((error) => {
  let fallbackConfig = {
    scriptPath: process.argv.slice(2).join(' '),
    scriptSlug: 'unknown',
    profileSlug: 'default',
    commandPath: path.join(AUTOMATION_DIR, 'commands', 'unknown.txt'),
    statusPath: path.join(AUTOMATION_DIR, 'status', 'unknown.json'),
  };

  try {
    fallbackConfig = resolveConfig(parseArgs(process.argv.slice(2)));
  } catch {
    // Keep the generic fallback if the arguments themselves were invalid.
  }

  writeStatus(fallbackConfig, {
    state: 'error',
    message: error instanceof Error ? error.message : String(error),
  });

  process.exit(1);
});
