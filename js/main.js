let siteConfig = null;

async function loadConfig() {
  const res = await fetch('config/site.json');
  siteConfig = await res.json();
  document.title = siteConfig.siteName;
  buildHeader();
  buildCategories();
  buildTools();
}

/* ===== Header & Subnav ===== */
function buildHeader() {
  const cfg = siteConfig;

  // ロゴ
  const logoEl = document.getElementById('site-logo');
  if (logoEl) logoEl.textContent = cfg.siteName;

  // PC サブナビ
  const subnav = document.getElementById('subnav');
  if (subnav) {
    subnav.innerHTML = cfg.navigation
      .map(n => `<a href="${n.file}" class="subnav-item" data-id="${n.id}">${n.icon} ${n.short}</a>`)
      .join('');
  }

  // モバイルナビ
  const mobileNav = document.getElementById('mobile-nav');
  if (mobileNav) {
    mobileNav.innerHTML = cfg.navigation
      .map(n => `<a href="${n.file}" class="mobile-nav-item">${n.icon} ${n.label}</a>`)
      .join('');
  }

  // ハンバーガー開閉
  const hamburger = document.getElementById('hamburger');
  if (hamburger && mobileNav) {
    hamburger.addEventListener('click', () => {
      mobileNav.classList.toggle('open');
      hamburger.classList.toggle('active');
    });
  }
}

/* ===== Category Grid ===== */
function buildCategories() {
  const grid = document.getElementById('category-grid');
  if (!grid) return;

  grid.innerHTML = siteConfig.navigation
    .map(n => `
      <a href="${n.file}" class="category-card" data-id="${n.id}">
        <div class="cat-icon-wrap">${n.icon}</div>
        <div class="cat-body">
          <div class="cat-label">${n.label}</div>
          <div class="cat-desc">${n.desc}</div>
        </div>
        <span class="cat-arrow">›</span>
      </a>`)
    .join('');
}

/* ===== Tools (hero + sidebar) ===== */
function buildTools() {
  const tools = siteConfig.tools;
  const icons = ['🧮', '📋'];

  // メインカラムのツールバー（横並び大ボタン）
  const mainTools = document.getElementById('main-tools');
  if (mainTools) {
    mainTools.innerHTML = tools
      .map((t, i) => `
        <a href="${t.file}" class="main-tool-btn">
          <span class="tool-icon">${icons[i] || '🔧'}</span>
          <span>${t.label}</span>
        </a>`)
      .join('');
  }

  // ヒーロー内ツールバー（スマホ用）
  const heroTools = document.getElementById('hero-tools');
  if (heroTools) {
    heroTools.innerHTML = tools
      .map((t, i) => `
        <a href="${t.file}" class="hero-tool-btn">
          ${icons[i] || '🔧'} ${t.label}
        </a>`)
      .join('');
  }

  // サイドバーのツールリスト
  const sideTools = document.getElementById('side-tools');
  if (sideTools) {
    sideTools.innerHTML = tools
      .map((t, i) => `
        <a href="${t.file}" class="side-tool-btn">
          <span class="side-tool-icon">${icons[i] || '🔧'}</span>
          <span>${t.label}</span>
        </a>`)
      .join('');
  }
}

document.addEventListener('DOMContentLoaded', loadConfig);
