import { createElement, useContext } from 'react';
import { ModalNoticeContext, type ModalNoticeProps } from './modalNoticeContext';

/*
 * R5 (#25): a slot at the top of every modal layer (dialogs, confirmations, the
 * task drawer). The application fills it (today: "a request is waiting for your
 * decision"), so something urgent stays visible while a modal covers the HUD,
 * without the modal components knowing what it is. The notice is inside the
 * modal: it is part of its focus order, and the modal stays the only layer that
 * receives input.
 */
export function ModalNotice(props: ModalNoticeProps) {
  const notice = useContext(ModalNoticeContext);
  return notice ? createElement(notice, props) : null;
}
