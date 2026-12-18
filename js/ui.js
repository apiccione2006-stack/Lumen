/**
 * ui.js — shared UI primitives: toasts, accessible modals, confirm/alert dialogs.
 * Views and modal controllers build their own content and reuse these helpers.
 */

import { icon } from './icons.js';
import { escapeHtml } from './utils.js';

/* --------------------------------- toasts --------------------------------- */

export function toast(message, { tone = 'default', duration = 2800 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast--${tone}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'error' ? 'alert' : tone === 'success' ? 'circleCheck' : 'info';
  el.innerHTML = `${icon(iconName, 'toast__icon', 18)}<span class="toast__text">${escapeHtml(message)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-visible'));
  setTimeout(() => {
    el.classList.remove('is-visible');
    setTimeout(() => el.remove(), 260);
  }, duration);
}

/* ---------------------------------- modal --------------------------------- */

let activeModal = null;

function getFocusable(container) {
  return [...container.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/**
 * Open an accessible modal dialog.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.subtitle]
 * @param {string} [opts.content]           HTML for the scrollable body
 * @param {string|null} [opts.footer]       HTML for the fixed footer (null = no footer)
 * @param {'sm'|'md'|'lg'} [opts.size]
 * @param {string} [opts.className]
 * @param {string} [opts.bodyClass]
 * @param {boolean} [opts.dismissible=true]
 * @param {(reason:string)=>void} [opts.onClose]
 * @returns {{root:HTMLElement, panel:HTMLElement, body:HTMLElement, footer:HTMLElement|null, close:(reason?:string)=>void, setTitle:(title:string, subtitle?:string)=>void}}
 */
export function openModal(opts = {}) {
  if (activeModal) activeModal.close('replaced');
  const {
    title = '', subtitle = '', content = '', footer = null, size = 'md',
    className = '', bodyClass = '', dismissible = true, onClose = null,
  } = opts;

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const root = document.createElement('div');
  root.className = 'modal-layer';
  root.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop></div>
    <section class="modal-panel modal-panel--${size}${className ? ` ${className}` : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
      <header class="modal-head">
        <div class="modal-heading">
          <h2 class="modal-title" id="modal-title">${escapeHtml(title)}</h2>
          <p class="modal-subtitle"${subtitle ? '' : ' hidden'}>${escapeHtml(subtitle)}</p>
        </div>
        <button type="button" class="icon-btn modal-close" data-modal-close aria-label="Close dialog">${icon('x', '', 20)}</button>
      </header>
      <div class="modal-body${bodyClass ? ` ${bodyClass}` : ''}">${content}</div>
      ${footer !== null && footer !== undefined ? `<footer class="modal-footer">${footer}</footer>` : ''}
    </section>`;

  const panel = root.querySelector('.modal-panel');
  const body = root.querySelector('.modal-body');
  const footerEl = root.querySelector('.modal-footer');
  const titleEl = root.querySelector('.modal-title');
  const subtitleEl = root.querySelector('.modal-subtitle');
  let closed = false;

  const close = (reason = 'programmatic') => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown, true);
    root.classList.remove('is-open');
    // Remove after the closing transition (CSS keeps it short).
    setTimeout(() => root.remove(), 180);
    document.body.classList.remove('modal-open');
    activeModal = null;
    if (onClose) onClose(reason);
    if (reason !== 'replaced' && previousFocus && document.contains(previousFocus)) {
      try { previousFocus.focus({ preventScroll: true }); } catch (err) { /* noop */ }
    }
  };

  const onKeydown = (event) => {
    if (activeModal !== handle) return;
    if (event.key === 'Escape' && dismissible) {
      event.preventDefault();
      event.stopPropagation();
      close('escape');
      return;
    }
    if (event.key === 'Tab') {
      const focusables = getFocusable(panel);
      if (!focusables.length) { event.preventDefault(); panel.focus(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const handle = {
    root,
    panel,
    body,
    footer: footerEl,
    close,
    setTitle(nextTitle, nextSubtitle) {
      titleEl.textContent = nextTitle || '';
      if (typeof nextSubtitle === 'string') {
        subtitleEl.textContent = nextSubtitle;
        subtitleEl.hidden = !nextSubtitle;
      }
    },
  };

  root.querySelector('[data-modal-backdrop]').addEventListener('click', () => {
    if (dismissible) close('backdrop');
  });
  root.querySelector('[data-modal-close]').addEventListener('click', () => close('button'));

  document.getElementById('modal-root').appendChild(root);
  activeModal = handle;
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onKeydown, true);
  requestAnimationFrame(() => {
    root.classList.add('is-open');
    if (dismissible) {
      const preferred = body.querySelector('[data-autofocus]');
      const focusables = getFocusable(panel);
      const target = preferred || focusables.find((el) => !el.matches('[data-modal-close]')) || panel;
      try { target.focus({ preventScroll: true }); } catch (err) { panel.focus(); }
    } else {
      panel.focus();
    }
  });

  return handle;
}

/* ---------------------------- confirm / alert ----------------------------- */

/**
 * Promise-based confirmation dialog. Resolves true only when confirmed.
 * Destructive actions focus Cancel by default.
 */
export function confirmDialog({
  title = 'Are you sure?', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel',
  tone = 'danger', iconName = 'alert',
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const danger = tone === 'danger';
    const handle = openModal({
      title,
      size: 'sm',
      className: 'modal--confirm',
      content: `
        <div class="confirm">
          <div class="confirm__icon confirm__icon--${danger ? 'danger' : 'brand'}">${icon(iconName, '', 24)}</div>
          <p class="confirm__message">${escapeHtml(message)}</p>
          <div class="modal-actions confirm__actions">
            <button type="button" class="btn btn-secondary" data-confirm-cancel>${escapeHtml(cancelLabel)}</button>
            <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm-ok>${escapeHtml(confirmLabel)}</button>
          </div>
        </div>`,
      onClose: () => finish(false),
    });
    handle.body.querySelector('[data-confirm-cancel]').addEventListener('click', () => { finish(false); handle.close('cancel'); });
    handle.body.querySelector('[data-confirm-ok]').addEventListener('click', () => { finish(true); handle.close('confirm'); });
    requestAnimationFrame(() => {
      const cancel = handle.body.querySelector('[data-confirm-cancel]');
      if (cancel) cancel.focus({ preventScroll: true });
    });
  });
}

/** Simple informational dialog with a single OK button. */
export function alertDialog({ title = 'Something to check', message = '', buttonLabel = 'OK', tone = 'danger', iconName = 'alert' } = {}) {
  return new Promise((resolve) => {
    const handle = openModal({
      title,
      size: 'sm',
      className: 'modal--confirm',
      content: `
        <div class="confirm">
          <div class="confirm__icon confirm__icon--${tone === 'danger' ? 'danger' : 'brand'}">${icon(iconName, '', 24)}</div>
          <p class="confirm__message">${escapeHtml(message)}</p>
          <div class="modal-actions confirm__actions">
            <button type="button" class="btn btn-primary" data-alert-ok>${escapeHtml(buttonLabel)}</button>
          </div>
        </div>`,
      onClose: () => resolve(),
    });
    handle.body.querySelector('[data-alert-ok]').addEventListener('click', () => handle.close('ok'));
    requestAnimationFrame(() => {
      const ok = handle.body.querySelector('[data-alert-ok]');
      if (ok) ok.focus({ preventScroll: true });
    });
  });
}
