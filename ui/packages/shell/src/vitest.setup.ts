import { vi } from 'vitest';

vi.mock('@stylexjs/stylex', () => ({
  defineVars: <T extends Record<string, unknown>>(vars: T): T => vars,
  createTheme: (_vars: unknown, overrides: Record<string, unknown>) => overrides,
  create: <T extends Record<string, unknown>>(styles: T): T => styles,
  keyframes: () => 'stylex-keyframes-mock',
  props: (..._args: unknown[]) => ({ className: 'stylex-mock' }),
}));

if (typeof HTMLDialogElement !== 'undefined') {
  const dialogProto = HTMLDialogElement.prototype as HTMLDialogElement & {
    showModal?: () => void;
    show?: () => void;
    close?: (returnValue?: string) => void;
  };

  if (!('returnValue' in dialogProto)) {
    const returnValues = new WeakMap<HTMLDialogElement, string>();
    Object.defineProperty(dialogProto, 'returnValue', {
      configurable: true,
      get(this: HTMLDialogElement) {
        return returnValues.get(this) ?? '';
      },
      set(this: HTMLDialogElement, value: string) {
        returnValues.set(this, String(value));
      },
    });
  }

  if (typeof dialogProto.showModal !== 'function') {
    dialogProto.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
      this.setAttribute('aria-modal', 'true');
    };
  }

  if (typeof dialogProto.show !== 'function') {
    dialogProto.show = function show(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  }

  if (typeof dialogProto.close !== 'function') {
    dialogProto.close = function close(this: HTMLDialogElement, returnValue?: string) {
      this.removeAttribute('open');
      this.removeAttribute('aria-modal');
      if (returnValue !== undefined) {
        this.returnValue = String(returnValue);
      }
      this.dispatchEvent(new Event('close'));
    };
  }
}

if (typeof HTMLElement !== 'undefined') {
  const htmlProto = HTMLElement.prototype as HTMLElement & {
    showPopover?: () => void;
    hidePopover?: () => void;
    togglePopover?: (force?: boolean) => boolean;
  };

  if (typeof htmlProto.showPopover !== 'function') {
    htmlProto.showPopover = function showPopover(this: HTMLElement) {
      if (!this.hasAttribute('data-popover-open')) {
        this.setAttribute('data-popover-open', 'true');
        this.dispatchEvent(new Event('toggle'));
      }
    };
  }

  if (typeof htmlProto.hidePopover !== 'function') {
    htmlProto.hidePopover = function hidePopover(this: HTMLElement) {
      if (this.hasAttribute('data-popover-open')) {
        this.removeAttribute('data-popover-open');
        this.dispatchEvent(new Event('toggle'));
      }
    };
  }

  if (typeof htmlProto.togglePopover !== 'function') {
    htmlProto.togglePopover = function togglePopover(this: HTMLElement, force?: boolean): boolean {
      const shouldOpen = force ?? !this.hasAttribute('data-popover-open');
      if (shouldOpen) {
        this.showPopover();
        return true;
      }
      this.hidePopover();
      return false;
    };
  }
}

const POPOVER_DELEGATION_KEY = '__zenvoraPopoverDelegationRegistered';
if (
  typeof document !== 'undefined' &&
  !(globalThis as Record<string, unknown>)[POPOVER_DELEGATION_KEY]
) {
  (globalThis as Record<string, unknown>)[POPOVER_DELEGATION_KEY] = true;
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const trigger = target.closest('[popovertarget]');
    if (!trigger) {
      return;
    }
    const popoverId = trigger.getAttribute('popovertarget');
    if (!popoverId) {
      return;
    }
    const popoverEl = document.getElementById(popoverId) as
      | (HTMLElement & {
          showPopover?: () => void;
          hidePopover?: () => void;
          togglePopover?: (force?: boolean) => boolean;
        })
      | null;
    if (!popoverEl) {
      return;
    }
    const action = trigger.getAttribute('popovertargetaction') ?? 'toggle';
    if (action === 'show') {
      popoverEl.showPopover?.();
    } else if (action === 'hide') {
      popoverEl.hidePopover?.();
    } else {
      popoverEl.togglePopover?.();
    }
  });
}
