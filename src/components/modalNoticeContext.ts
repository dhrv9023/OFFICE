import { createContext, type ComponentType } from 'react';

export interface ModalNoticeProps {
  /**
   * `confirmation`: the modal asks for a decision that must not be side-stepped;
   * the notice may inform but must not offer a way out. Otherwise the notice may
   * offer to close this modal (as its own close button would) and go elsewhere.
   */
  readonly kind: 'confirmation' | 'dialog' | 'drawer';
  /** Closes this modal exactly as its close button does; null when it cannot be closed now. */
  readonly requestClose: (() => void) | null;
}

/** The component the application shows at the top of every modal (see ModalNotice). */
export const ModalNoticeContext = createContext<ComponentType<ModalNoticeProps> | null>(null);
