import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MessageCircle, X, User, Bot, History, ChevronDown } from 'lucide-react';
import { useI18n } from '../i18n';

export default function ChatSidebar({
  showChat,
  setShowChat,
  chatHistory,
  chatInput,
  setChatInput,
  chatLoading,
  handleSendChat,
  historiesByFile = {},
  currentFilePath,
  onSelectHistory,
  width,
}) {
  const { t } = useI18n();
  const messagesContainerRef = useRef(null);
  const prevHistoryLengthRef = useRef(0);
  const [showHistoryMenu, setShowHistoryMenu] = useState(false);
  const historyEntries = Object.entries(historiesByFile)
    .map(([path, messages]) => ({ path, count: Math.max(0, (messages?.length || 0) - 2) }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => a.path.localeCompare(b.path));

  // 只在消息数量变化或 AI 回复时滚动聊天容器到底部
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    
    const currentLength = chatHistory.length;
    if (currentLength > prevHistoryLengthRef.current || chatLoading) {
      // 滚动聊天容器到底部，而不是整个页面
      container.scrollTop = container.scrollHeight;
    }
    prevHistoryLengthRef.current = currentLength;
  }, [chatHistory, chatLoading]);

  if (!showChat) return null;

  // 过滤掉注入的代码上下文消息（前两条），只显示用户实际的对话
  const visibleHistory = chatHistory.length > 2 
    ? chatHistory.slice(2)  // 跳过前两条（代码注入 + AI确认）
    : chatHistory;

  return (
    <div className="chat-sidebar" style={{ width: `${width}px` }}>
      <div className="chat-header">
        <span><MessageCircle size={14} /> {t('chatTitle')}</span>
        <div className="chat-header-actions">
          <button className={'chat-history-toggle' + (showHistoryMenu ? ' active' : '')} onClick={() => setShowHistoryMenu((value) => !value)} title={t('chatHistory')}>
            <History size={15} /><ChevronDown size={12} />
          </button>
          <button className="chat-close" onClick={() => setShowChat(false)} title={t('closeChat')}><X size={16} /></button>
        </div>
      </div>
      {showHistoryMenu && (
        <div className="chat-history-menu">
          <div className="chat-history-label">{t('chatHistory')}</div>
          {historyEntries.length ? historyEntries.map((entry) => (
            <button
              type="button"
              key={entry.path}
              className={entry.path === currentFilePath ? 'active' : ''}
              onClick={() => { onSelectHistory?.(entry.path); setShowHistoryMenu(false); }}
            >
              <span>{entry.path.split('/').pop()}</span>
              <small>{entry.path === currentFilePath ? t('currentFile') : t('messagesCount', { count: entry.count })}</small>
            </button>
          )) : <p>{t('noChatHistory')}</p>}
        </div>
      )}
      <div className="chat-messages" ref={messagesContainerRef}>
        {visibleHistory.length === 0 && (
          <div className="chat-welcome"><p>{t('chatWelcome')}</p></div>
        )}
        {visibleHistory.map((msg, idx) => (
          <div key={idx} className={`chat-message ${msg.role}`}>
            <div className="chat-avatar">{msg.role === 'user' ? <User size={18} /> : <Bot size={18} />}</div>
            <div className="chat-content">
              {msg.content ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
              ) : (
                chatLoading && idx === visibleHistory.length - 1 ? t('thinking') : ''
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="chat-input-area">
        <input
          type="text"
          placeholder={t('questionPlaceholder')}
          value={chatInput}
          onChange={(e) => setChatInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleSendChat()}
          disabled={chatLoading}
        />
        <button onClick={handleSendChat} disabled={chatLoading || !chatInput.trim()}>
          {t('send')}
        </button>
      </div>
    </div>
  );
}
