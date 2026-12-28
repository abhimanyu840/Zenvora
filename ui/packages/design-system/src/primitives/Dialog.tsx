import { useEffect, useId, useRef, type ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon } from './Icon';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg';
  children: ReactNode;
  footer?: ReactNode;
}

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  side?: 'right' | 'left';
  blocking?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}

const styles = stylex.create({
  dialogBase: {
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    overscrollBehavior: 'contain',
    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.45)',
    maxWidth: 'calc(100vw - 32px)',
    maxHeight: 'calc(100dvh - 32px)',
    overflow: 'hidden',
    '@media (prefers-reduced-motion: reduce)': {
      animationName: 'none',
      transitionDuration: '0ms',
    },
    '::backdrop': {
      '@media (prefers-reduced-motion: reduce)': {
        animationName: 'none',
        transitionDuration: '0ms',
      },
    },
  },
  modalDialog: {
    borderRadius: tokens.radiusLg,
    marginTop: 'auto',
    marginRight: 'auto',
    marginBottom: 'auto',
    marginLeft: 'auto',
  },
  modalSm: {
    width: '420px',
  },
  modalMd: {
    width: '540px',
  },
  modalLg: {
    width: '720px',
  },
  drawerDialog: {
    width: '440px',
    height: '100dvh',
    maxHeight: '100dvh',
    maxWidth: '100vw',
    borderRadius: 0,
    marginTop: 0,
    marginBottom: 0,
  },
  drawerRight: {
    marginInlineStart: 'auto',
    marginInlineEnd: 0,
    borderStartStartRadius: tokens.radiusLg,
    borderEndStartRadius: tokens.radiusLg,
  },
  drawerLeft: {
    marginInlineStart: 0,
    marginInlineEnd: 'auto',
    borderStartEndRadius: tokens.radiusLg,
    borderEndEndRadius: tokens.radiusLg,
  },
  inner: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    maxHeight: 'inherit',
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceLg,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  titleGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
  },
  title: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '16px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  description: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '13px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  closeButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textSecondary,
    cursor: 'pointer',
    flexShrink: 0,
    '@media (prefers-reduced-motion: reduce)': {
      transitionDuration: '0ms',
    },
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      color: tokens.textPrimary,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  body: {
    paddingBlock: tokens.spaceLg,
    paddingInline: tokens.spaceLg,
    overflowY: 'auto',
    flexGrow: 1,
    fontSize: '13px',
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceLg,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
  },
});

function useTopLayerDialog(open: boolean, blocking: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);

  const restoreFocus = () => {
    const prev = previousActiveRef.current;
    previousActiveRef.current = null;
    if (prev && prev.isConnected) {
      prev.focus();
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        previousActiveRef.current = document.activeElement as HTMLElement | null;
        if (blocking) {
          dialog.showModal();
        } else {
          dialog.show();
        }
      }
    } else if (dialog.open) {
      dialog.returnValue = '';
      dialog.close();
      restoreFocus();
    }
  }, [open, blocking]);

  const handleNativeClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    restoreFocus();
    if (open) {
      onClose();
    }
  };

  const requestClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
      if (dialog.open) {
        dialog.close();
        return;
      }
    }
    onClose();
  };

  return { dialogRef, handleNativeClose, requestClose };
}

export function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  children,
  footer,
}: ModalProps) {
  const titleId = useId();
  const descId = useId();
  const { dialogRef, handleNativeClose, requestClose } = useTopLayerDialog(open, true, onClose);

  const sizeStyle =
    size === 'sm' ? styles.modalSm : size === 'lg' ? styles.modalLg : styles.modalMd;

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={handleNativeClose}
      {...stylex.props(styles.dialogBase, styles.modalDialog, sizeStyle)}
    >
      <div {...stylex.props(styles.inner)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <h2 id={titleId} {...stylex.props(styles.title)}>
              {title}
            </h2>
            {description ? (
              <p id={descId} {...stylex.props(styles.description)}>
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={requestClose}
            {...stylex.props(styles.closeButton)}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div {...stylex.props(styles.body)}>{children}</div>
        {footer ? <div {...stylex.props(styles.footer)}>{footer}</div> : null}
      </div>
    </dialog>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  description,
  side = 'right',
  blocking = true,
  children,
  footer,
}: DrawerProps) {
  const titleId = useId();
  const descId = useId();
  const { dialogRef, handleNativeClose, requestClose } = useTopLayerDialog(open, blocking, onClose);

  const sideStyle = side === 'left' ? styles.drawerLeft : styles.drawerRight;

  useEffect(() => {
    if (!open || blocking) {
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') {
        return;
      }
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !dialog.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => {
      dialog.removeEventListener('keydown', onKeyDown);
    };
  }, [open, blocking, dialogRef]);

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      data-side={side}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={handleNativeClose}
      {...stylex.props(styles.dialogBase, styles.drawerDialog, sideStyle)}
    >
      <div {...stylex.props(styles.inner)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <h2 id={titleId} {...stylex.props(styles.title)}>
              {title}
            </h2>
            {description ? (
              <p id={descId} {...stylex.props(styles.description)}>
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={requestClose}
            {...stylex.props(styles.closeButton)}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div {...stylex.props(styles.body)}>{children}</div>
        {footer ? <div {...stylex.props(styles.footer)}>{footer}</div> : null}
      </div>
    </dialog>
  );
}
