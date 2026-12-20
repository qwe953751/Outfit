interface ComposerKey {
  key: string;
  shiftKey: boolean;
  /** 注音等輸入法正在選字。 */
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * 聊天輸入框的 Enter 是不是要送出。Shift+Enter 換行；選字時的 Enter 只確認文字
 * （Safari 選字結束那一下 isComposing 已是 false，要看 keyCode 229）；觸控裝置用按鈕送出。
 */
export const sendsOnEnter = ({ key, shiftKey, isComposing, keyCode }: ComposerKey, touch: boolean) =>
  key === 'Enter' && !shiftKey && !isComposing && keyCode !== 229 && !touch;
