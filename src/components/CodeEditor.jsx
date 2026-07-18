import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Editor from '@monaco-editor/react';
import { MessageCircle, MessageSquarePlus, ScanSearch, Bot, Check, Lightbulb, Maximize2, Minimize2, Code, BookOpen, Eye, EyeOff, GraduationCap, ArrowLeft, Play, X, GitBranch, Loader2, BarChart3 } from 'lucide-react';
import { getPrerequisites, simulateCode } from '../api';
import { useCallTree } from '../hooks/useCallTree';
import RunPanel from './RunPanel';
import TensorVisualizer from './TensorVisualizer';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import { viewAfterPrerequisites } from '../lib/editorView';
import { groupReviewThreadsByStartLine } from '../lib/reviewThreads';
import ReviewLinePopover from './ReviewLinePopover';

const MONACO_LANGUAGE_BY_EXT = {
  py: 'python', pyi: 'python', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', vue: 'html', svelte: 'html',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', c: 'cpp', cc: 'cpp', cpp: 'cpp',
  cxx: 'cpp', h: 'cpp', hh: 'cpp', hpp: 'cpp', css: 'css', scss: 'scss', sass: 'scss', less: 'less',
  yaml: 'yaml', yml: 'yaml', sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ipynb: 'json', json: 'json',
};

function editorLanguage(filePath = '') {
  return MONACO_LANGUAGE_BY_EXT[filePath.split('.').pop()?.toLowerCase()] || 'plaintext';
}

function reviewPopoverPlacement(editor, line) {
  const visiblePosition = editor.getScrolledVisiblePosition({ lineNumber: line, column: 1 });
  if (!visiblePosition) return null;
  const editorHeight = editor.getLayoutInfo()?.height || 0;
  const lineHeight = Math.max(1, Number(visiblePosition.height) || 20);
  const placeBelow = visiblePosition.top + lineHeight <= editorHeight / 2;
  const offset = placeBelow
    ? Math.max(8, visiblePosition.top + lineHeight + 4)
    : Math.max(8, editorHeight - visiblePosition.top + 4);
  return {
    top: placeBelow ? offset : null,
    bottom: placeBelow ? null : offset,
    availableHeight: Math.max(64, editorHeight - offset - 8),
  };
}

function effectiveSelectionEndLine(selection) {
  const startLine = Number(selection?.startLineNumber) || 1;
  const endLine = Math.max(startLine, Number(selection?.endLineNumber) || startLine);
  return endLine > startLine && Number(selection?.endColumn) === 1 ? endLine - 1 : endLine;
}

export default function CodeEditor({
  codeFiles,
  activeFileIndex,
  loadingFilePath,
  currentExplanation,
  explaining,
  explainingFilePath,
  handleExplainFile,
  showChat,
  setShowChat,
  editorRef,
  explainBtnRef,
  chatBtnRef,
  isFullscreen,
  setIsFullscreen,
  callTreeData,
  callTreeLoading,
  onFileNavigate,
  pendingNavigate,
  onPendingNavigateDone,
  onAskAI,
  onShowCallTreeGraph,
  showReview,
  reviewThreads = [],
  selectedReviewThread,
  reviewNavigationNonce = 0,
  reviewing,
  reviewBusy,
  replyingReviewThreadId,
  reviewReplyDrafts,
  onToggleReview,
  onAddReviewComment,
  onReviewSelection,
  onOpenReviewThread,
  onReplyReviewThread,
  onSetReviewReplyDraft,
  onSetReviewVerdict,
  onToggleReviewHandled,
}) {
  const { t } = useI18n();
  const { isDark: appIsDarkTheme } = useTheme();
  const [viewMode, setViewMode] = useState('code'); // 'code' | 'notebook' | 'prerequisites'
  const [showComments, setShowComments] = useState(true);
  const [prerequisites, setPrerequisites] = useState({}); // 按文件路径存储
  const [loadingPrerequisitesByFile, setLoadingPrerequisitesByFile] = useState({});
  const currentFilePathRef = useRef('');
  const previousViewModeRef = useRef('code');
  const reviewDecorationIdsRef = useRef([]);
  const monacoApiRef = useRef(null);
  const [mountedEditor, setMountedEditor] = useState(null);
  const [reviewLinePopover, setReviewLinePopover] = useState(null);
  const reviewLineGroups = useMemo(
    () => groupReviewThreadsByStartLine(reviewThreads),
    [reviewThreads],
  );

  // 调用关系浮窗
  const {
    monacoEditorRef, callInfoPopup, setCallInfoPopup, handleEditorMount,
    navigateToFunction, getFuncCallInfo, resolveFilePath, filePathMatch
  } = useCallTree({ callTreeData, codeFiles, activeFileIndex, onFileNavigate, pendingNavigate, onPendingNavigateDone });

  // 模拟运行
  const [showRun, setShowRun] = useState(false);
  const [selectedCode, setSelectedCode] = useState('');
  const [selectionStartLine, setSelectionStartLine] = useState(1);
  const [selectionEndLine, setSelectionEndLine] = useState(1);
  const [selectionWidget, setSelectionWidget] = useState(null); // { top, left }
  const [selectionRunning, setSelectionRunning] = useState(false);
  const [selectionResult, setSelectionResult] = useState(null);

  // 可视化
  const [vizData, setVizData] = useState(null); // { steps: [...] } or null
  const [vizError, setVizError] = useState(''); // 不可可视化时的提示

  // 当解读完成后自动切换到 notebook 视图
  useEffect(() => {
    if (currentExplanation?.blocks && viewMode === 'code') {
      setViewMode('notebook');
    }
  }, [currentExplanation]);

  // 切换文件时重置视图模式
  useEffect(() => {
    const defaultView = currentExplanation?.blocks ? 'notebook' : 'code';
    previousViewModeRef.current = defaultView;
    setViewMode(defaultView);
    // 切换文件时关闭运行面板
    setShowRun(false);
    setSelectedCode('');
  }, [activeFileIndex]);

  const currentFilePath = codeFiles[activeFileIndex]?.path;
  useEffect(() => { currentFilePathRef.current = currentFilePath || ''; }, [currentFilePath]);
  const isCurrentFileExplaining = explaining && explainingFilePath === currentFilePath;
  const currentPrerequisites = prerequisites[currentFilePath];
  const isCurrentPrerequisitesLoading = Boolean(currentFilePath && loadingPrerequisitesByFile[currentFilePath]);

  const enterPrerequisites = useCallback(() => {
    if (viewMode !== 'prerequisites') previousViewModeRef.current = viewMode;
    setViewMode('prerequisites');
  }, [viewMode]);

  const returnFromPrerequisites = useCallback(() => {
    setViewMode(viewAfterPrerequisites(
      previousViewModeRef.current,
      Boolean(currentExplanation?.blocks),
    ));
  }, [currentExplanation]);

  // 关闭浮窗
  const closeCallInfoPopup = () => setCallInfoPopup(null);

  // 审查意见只装饰原始代码视图。范围高亮可以重叠，但每个起始行只保留一个聚合气泡。
  useEffect(() => {
    const editor = mountedEditor;
    const monaco = monacoApiRef.current;
    if (!editor || !monaco || viewMode !== 'code') return;
    const model = editor.getModel();
    const maxLine = model?.getLineCount() || 1;
    const activeThreads = reviewLineGroups.flatMap((group) => group.threads);
    const lineDecorations = activeThreads.map((thread) => {
        const startLine = Math.min(maxLine, Math.max(1, Number(thread.startLine) || 1));
        const endLine = Math.min(maxLine, Math.max(startLine, Number(thread.endLine) || startLine));
        const severity = ['error', 'warning', 'suggestion', 'note'].includes(thread.severity) ? thread.severity : 'note';
        const state = thread.status === 'handled' ? ' handled' : '';
        return {
          range: new monaco.Range(startLine, 1, endLine, 1),
          options: {
            isWholeLine: true,
            className: `review-line review-line-${severity}${state}`,
            overviewRuler: {
              color: severity === 'error' ? '#d36b66' : severity === 'warning' ? '#d6a551' : '#6f9c7c',
              position: monaco.editor.OverviewRulerLane.Right,
            },
          },
        };
      });
    const groupedGlyphs = reviewLineGroups.map((group) => {
      const line = Math.min(maxLine, Math.max(1, Number(group.line) || 1));
      const allHandled = group.threads.every((thread) => thread.status === 'handled');
      const countClass = group.count > 9 ? '9-plus' : String(group.count);
      const titles = group.threads
        .slice(0, 4)
        .map((thread) => `- ${thread.title || t('reviewUntitledComment')}`)
        .join('\n');
      return {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `review-glyph review-glyph-${group.severity}${allHandled ? ' handled' : ''} review-glyph-count-${countClass}`,
          glyphMarginHoverMessage: {
            value: `**${t('reviewCommentCount', { count: group.count })}**${titles ? `\n\n${titles}` : ''}`,
          },
        },
      };
    });
    const decorations = [...lineDecorations, ...groupedGlyphs];
    reviewDecorationIdsRef.current = editor.deltaDecorations(reviewDecorationIdsRef.current, decorations);
    return () => {
      if (!editor.getModel()?.isDisposed()) {
        reviewDecorationIdsRef.current = editor.deltaDecorations(reviewDecorationIdsRef.current, []);
      }
    };
  }, [mountedEditor, reviewLineGroups, viewMode, currentFilePath, t]);

  useEffect(() => {
    const editor = mountedEditor;
    const monaco = monacoApiRef.current;
    if (!editor || !monaco) return;
    const disposable = editor.onMouseDown((event) => {
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const line = event.target.position?.lineNumber;
      if (!line) return;
      const maxLine = editor.getModel()?.getLineCount() || 1;
      const matchingGroups = reviewLineGroups.filter((group) => (
        line === Math.min(maxLine, Math.max(1, Number(group.line) || 1))
      ));
      const matchingThreads = matchingGroups.flatMap((group) => group.threads);
      if (!matchingThreads.length) return;

      const placement = reviewPopoverPlacement(editor, line);
      if (!placement) return;
      setReviewLinePopover((current) => (
        current?.line === line
          ? null
          : { line, ...placement, threadIds: matchingThreads.map((thread) => thread.id) }
      ));
    });
    return () => disposable.dispose();
  }, [mountedEditor, reviewLineGroups]);

  // Popover belongs to the current code viewport; switching file/view invalidates its anchor.
  useEffect(() => {
    setReviewLinePopover(null);
  }, [currentFilePath, viewMode]);

  useEffect(() => {
    const editor = mountedEditor;
    const line = reviewLinePopover?.line;
    if (!editor || !line) return;
    const updateAnchor = () => {
      const placement = reviewPopoverPlacement(editor, line);
      if (!placement) {
        setReviewLinePopover(null);
        return;
      }
      setReviewLinePopover((current) => (
        current && (
          current.top !== placement.top
          || current.bottom !== placement.bottom
          || current.availableHeight !== placement.availableHeight
        ) ? { ...current, ...placement } : current
      ));
    };
    const scrollDisposable = editor.onDidScrollChange(updateAnchor);
    const layoutDisposable = editor.onDidLayoutChange(updateAnchor);
    return () => {
      scrollDisposable.dispose();
      layoutDisposable.dispose();
    };
  }, [mountedEditor, reviewLinePopover?.line]);

  useEffect(() => {
    if (selectedReviewThread && !selectedReviewThread.stale) setViewMode('code');
  }, [selectedReviewThread?.id, reviewNavigationNonce]);

  useEffect(() => {
    if (!selectedReviewThread || selectedReviewThread.stale || !mountedEditor) return;
    const model = mountedEditor.getModel();
    const maxLine = model?.getLineCount() || 1;
    const startLine = Math.min(maxLine, Math.max(1, Number(selectedReviewThread.startLine) || 1));
    const endLine = Math.min(maxLine, Math.max(startLine, Number(selectedReviewThread.endLine) || startLine));
    const range = {
      startLineNumber: startLine,
      startColumn: 1,
      endLineNumber: endLine,
      endColumn: model?.getLineMaxColumn(endLine) || 1,
    };
    mountedEditor.setSelection(range);
    mountedEditor.revealRangeInCenter(range);
    mountedEditor.focus();
  }, [selectedReviewThread?.id, reviewNavigationNonce, mountedEditor]);

  // 追踪编辑器选中的代码，鼠标松开后才显示浮动按钮
  useEffect(() => {
    const editor = mountedEditor;
    if (!editor) return;
    
    // 选区变化时只记录文本，不显示按钮（避免拖拽时按钮挡住鼠标）
    const selDisposable = editor.onDidChangeCursorSelection(() => {
      const selection = editor.getSelection();
      if (selection && !selection.isEmpty()) {
        const text = editor.getModel().getValueInRange(selection);
        if (text.trim()) {
          setSelectedCode(text);
          setSelectionStartLine(selection.startLineNumber);
          setSelectionEndLine(effectiveSelectionEndLine(selection));
          // 先隐藏按钮，等 mouseup 再显示
          setSelectionWidget(null);
          return;
        }
      }
      setSelectedCode('');
      setSelectionWidget(null);
    });

    // mouseup 时如果有选中文本，显示浮动按钮
    const editorDom = editor.getDomNode();
    const handleMouseUp = () => {
      // 延迟一帧确保选区已更新
      requestAnimationFrame(() => {
        const selection = editor.getSelection();
        if (!selection || selection.isEmpty()) return;
        const text = editor.getModel().getValueInRange(selection);
        if (!text.trim()) return;
        
        try {
          // 用选区视觉上靠下的那个位置
          const startLine = selection.startLineNumber;
          const endLine = effectiveSelectionEndLine(selection);
          const bottomLine = Math.max(startLine, endLine);
          const pos = { lineNumber: bottomLine, column: 1 };
          const coords = editor.getScrolledVisiblePosition(pos);
          if (coords) {
            setSelectionWidget({ top: coords.top + 20, right: 16 });
          }
        } catch (e) {
          setSelectionWidget({ top: 60, right: 16 });
        }
      });
    };

    editorDom?.addEventListener('mouseup', handleMouseUp);
    editorDom?.addEventListener('keyup', handleMouseUp);
    
    return () => {
      selDisposable.dispose();
      editorDom?.removeEventListener('mouseup', handleMouseUp);
      editorDom?.removeEventListener('keyup', handleMouseUp);
    };
  }, [mountedEditor]);

  // 运行选中代码
  const handleRunSelection = async () => {
    if (!selectedCode || selectionRunning) return;
    setSelectionRunning(true);
    setSelectionResult(null);
    setSelectionWidget(null);
    setShowRun(true); // 立刻打开面板显示 loading
    try {
      const res = await simulateCode(selectedCode);
      setSelectionResult(res);
    } catch (err) {
      setSelectionResult({ success: false, error: err.message });
    } finally {
      setSelectionRunning(false);
    }
  };

  // 问 AI：把选中代码发送到 Chat 侧栏
  const handleAskAI = () => {
    if (!selectedCode) return;
    setSelectionWidget(null);
    onAskAI?.(selectedCode);
  };

  const selectedReviewScope = () => ({
    selectedCode,
    startLine: selectionStartLine,
    endLine: selectionEndLine,
  });

  const handleAddReviewComment = () => {
    if (!selectedCode) return;
    setSelectionWidget(null);
    onAddReviewComment?.(selectedReviewScope());
  };

  const handleReviewSelectedCode = () => {
    if (!selectedCode) return;
    setSelectionWidget(null);
    onReviewSelection?.(selectedReviewScope());
  };

  const handleToggleReview = () => {
    if (!showReview) setViewMode('code');
    onToggleReview?.();
  };

  // 可视化：解析选中代码中的 tensor/维度变化
  const handleVisualize = () => {
    if (!selectedCode) return;
    setSelectionWidget(null);
    const steps = parseTensorOps(selectedCode, selectionStartLine);
    if (steps.length > 0) {
      setVizData({ steps });
      setVizError('');
    } else {
      setVizError(t('visualizationNoOps'));
      setVizData(null);
    }
  };

  // 解析代码中的 tensor 操作
  const parseTensorOps = (code, startLine) => {
    const steps = [];
    const lines = code.split('\n');
    
    // 匹配常见的 tensor 操作模式
    const patterns = [
      // reshape / view: x.reshape(B, C, H, W) or x.view(...)
      { regex: /\.(?:reshape|view)\s*\(([^)]+)\)/i, type: 'reshape' },
      // permute / transpose: x.permute(0, 2, 1) or x.transpose(1, 2)
      { regex: /\.(?:permute|transpose)\s*\(([^)]+)\)/i, type: 'permute' },
      // squeeze / unsqueeze
      { regex: /\.(?:squeeze|unsqueeze)\s*\(([^)]*)\)/i, type: 'squeeze' },
      // flatten
      { regex: /\.flatten\s*\(([^)]*)\)/i, type: 'flatten' },
      // nn.Linear(in, out)
      { regex: /nn\.Linear\s*\(([^)]+)\)/i, type: 'linear' },
      // nn.Conv2d(in_ch, out_ch, kernel)
      { regex: /nn\.Conv[12]d\s*\(([^)]+)\)/i, type: 'conv' },
      // nn.BatchNorm / LayerNorm
      { regex: /nn\.(?:BatchNorm[12]d|LayerNorm)\s*\(([^)]+)\)/i, type: 'norm' },
      // matmul / @ / torch.mm / torch.bmm
      { regex: /(?:torch\.(?:matmul|mm|bmm)|@)\s*/i, type: 'matmul' },
      // cat / stack
      { regex: /torch\.(?:cat|stack)\s*\(([^)]*)\)/i, type: 'concat' },
      // nn.Embedding(num, dim)
      { regex: /nn\.Embedding\s*\(([^)]+)\)/i, type: 'embedding' },
      // softmax / attention
      { regex: /(?:F\.softmax|\.softmax|F\.scaled_dot_product_attention|attention)\s*\(/i, type: 'attention' },
      // nn.Dropout
      { regex: /nn\.Dropout\s*\(([^)]*)\)/i, type: 'dropout' },
      // nn.MaxPool / AvgPool
      { regex: /nn\.(?:Max|Avg)Pool[12]d\s*\(([^)]+)\)/i, type: 'pool' },
      // nn.ReLU / GELU / activation
      { regex: /nn\.(?:ReLU|GELU|SiLU|Sigmoid|Tanh|LeakyReLU)\s*\(/i, type: 'activation' },
      // .mean / .sum with dim
      { regex: /\.(?:mean|sum)\s*\(([^)]*)\)/i, type: 'reduce' },
      // expand / repeat / repeat_interleave
      { regex: /\.(?:expand|repeat|repeat_interleave)\s*\(([^)]+)\)/i, type: 'expand' },
      // chunk / split
      { regex: /(?:\.chunk|\.split|torch\.chunk|torch\.split)\s*\(([^)]+)\)/i, type: 'split' },
    ];
    
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      
      for (const { regex, type } of patterns) {
        const match = trimmed.match(regex);
        if (match) {
          steps.push({
            line: startLine + idx,
            code: trimmed,
            type,
            args: match[1]?.trim() || '',
            label: getOpLabel(type, match[1]?.trim() || '', trimmed),
          });
          break; // 每行只匹配一个操作
        }
      }
    });
    
    return steps;
  };

  // 获取操作的可读标签
  const getOpLabel = (type, args, code) => {
    const labels = {
      reshape: `Reshape → (${args})`,
      permute: `Permute → (${args})`,
      squeeze: args ? `Squeeze dim=${args}` : 'Squeeze',
      flatten: args ? `Flatten(${args})` : 'Flatten',
      linear: `Linear(${args})`,
      conv: `Conv(${args})`,
      norm: `Normalize(${args})`,
      matmul: 'MatMul',
      concat: 'Concat/Stack',
      embedding: `Embedding(${args})`,
      attention: 'Attention/Softmax',
      dropout: `Dropout(${args || '0.5'})`,
      pool: `Pool(${args})`,
      activation: code.match(/nn\.(\w+)/)?.[1] || 'Activation',
      reduce: `Reduce(${args})`,
      expand: `Expand(${args})`,
      split: `Split(${args})`,
    };
    return labels[type] || type;
  };

  // 获取前置知识
  const handleGetPrerequisites = async () => {
    const file = codeFiles[activeFileIndex];
    
    if (!file || currentPrerequisites) {
      enterPrerequisites();
      return;
    }
    
    const requestedPath = file.path;
    setLoadingPrerequisitesByFile(prev => ({ ...prev, [requestedPath]: true }));
    try {
      const data = await getPrerequisites(file.path, file.content);
      setPrerequisites(prev => ({ ...prev, [file.path]: data.prerequisites }));
      // 只在请求仍属于当前文件时切换视图；其他文件的结果只写入缓存。
      if (currentFilePathRef.current === requestedPath) enterPrerequisites();
    } catch (err) {
      console.error('获取前置知识失败:', err);
    } finally {
      setLoadingPrerequisitesByFile(prev => ({ ...prev, [requestedPath]: false }));
    }
  };

  const toggleFullscreen = () => {
    setIsFullscreen(!isFullscreen);
    document.body.style.overflow = !isFullscreen ? 'hidden' : '';
  };

  const stripComments = (code) => {
    return code.split('\n').map(line => {
      let inString = false;
      let stringChar = '';
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if ((char === '"' || char === "'") && (i === 0 || line[i-1] !== '\\')) {
          if (!inString) {
            inString = true;
            stringChar = char;
          } else if (char === stringChar) {
            inString = false;
          }
        }
        if (char === '#' && !inString) {
          return line.substring(0, i).trimEnd();
        }
      }
      return line;
    }).join('\n');
  };

  const getCodeBlocks = () => {
    if (!currentExplanation?.blocks || !codeFiles[activeFileIndex]) return null;
    
    const fileContent = codeFiles[activeFileIndex].content;
    const allLines = fileContent.split('\n');
    
    return currentExplanation.blocks.map((block, idx) => {
      const startLine = Math.max(1, block.startLine || 1);
      const endLine = Math.min(allLines.length, block.endLine || allLines.length);
      const startIdx = startLine - 1;
      const endIdx = endLine;
      const codeLines = [...allLines.slice(startIdx, endIdx)];
      
      if (block.comments && Array.isArray(block.comments)) {
        block.comments.forEach(({ line, code, comment }) => {
          if (!comment) return;
          if (line) {
            const lineIdx = line - startLine;
            if (lineIdx >= 0 && lineIdx < codeLines.length && !codeLines[lineIdx].includes('#')) {
              codeLines[lineIdx] = `${codeLines[lineIdx]}  # ${comment}`;
            }
          } else if (code) {
            for (let i = 0; i < codeLines.length; i++) {
              if (codeLines[i].includes(code) && !codeLines[i].includes('#')) {
                codeLines[i] = `${codeLines[i]}  # ${comment}`;
                break;
              }
            }
          }
        });
      }
      
      return { ...block, idx, code: codeLines.join('\n'), actualStartLine: startLine, actualEndLine: endLine };
    });
  };

  const codeBlocks = getCodeBlocks();

  // 分类图标和颜色
  const categoryConfig = {
    concept: { label: t('categoryConcept'), color: '#00d4ff' },
    math: { label: t('categoryMath'), color: '#f59e0b' },
    api: { label: 'API', color: '#10b981' },
    domain: { label: t('categoryDomain'), color: '#8b5cf6' }
  };

  // 代码块编辑与本地模拟运行状态
  const [editedCodes, setEditedCodes] = useState({}); // 存储用户编辑的代码
  const [runningIdx, setRunningIdx] = useState(null); // 正在运行的代码块索引
  const [codeOutputs, setCodeOutputs] = useState({}); // 存储运行结果
  
  // 运行代码
  const handleRunCode = async (code, idx) => {
    setRunningIdx(idx);
    try {
      const result = await simulateCode(code);
      setCodeOutputs(prev => ({ ...prev, [idx]: result }));
    } catch (err) {
      setCodeOutputs(prev => ({ ...prev, [idx]: { success: false, error: err.message } }));
    } finally {
      setRunningIdx(null);
    }
  };
  
  // 获取当前代码（用户编辑过的或原始的）
  const getCode = (idx, originalCode) => {
    return editedCodes[idx] !== undefined ? editedCodes[idx] : originalCode;
  };

  return (
    <div className="code-main">
      <div className="code-editor-wrapper">
        <div className="editor-header">
          {viewMode === 'prerequisites' ? (
            <>
              <button type="button" className="back-btn" onClick={returnFromPrerequisites} aria-label={t('backToCode')}>
                <ArrowLeft size={14} /> {t('backToCode')}
              </button>
              <span className="prereq-title">{t('prerequisiteFor', { file: codeFiles[activeFileIndex]?.path })}</span>
            </>
          ) : (
            <>
              <span>{codeFiles[activeFileIndex]?.path}</span>
              <div className="editor-actions">
                {callTreeLoading && (
                  <span className="calltree-status loading" title={t('callTreeLoading')}>
                    <Loader2 size={14} className="spin" /> {t('fileCallGraph')}
                  </span>
                )}
                {!callTreeLoading && callTreeData && (
                  <button type="button" className="calltree-status ready" title={t('fileCallGraphHint')} onClick={onShowCallTreeGraph}>
                    <GitBranch size={14} /> {t('fileCallGraph')}
                  </button>
                )}
                <button
                  className={`run-toggle-btn ${showRun ? 'active' : ''}`}
                  onClick={() => setShowRun(!showRun)}
                  title={t('simulateRun')}
                >
                  <Play size={14} />
                </button>
                
                {currentExplanation?.blocks && (
                  <>
                    {viewMode === 'notebook' && (
                      <button className={`comment-toggle ${showComments ? 'active' : ''}`} onClick={() => setShowComments(!showComments)} title={showComments ? t('hideComments') : t('showComments')}>
                        {showComments ? <Eye size={14} /> : <EyeOff size={14} />}
                      </button>
                    )}
                    <div className="view-toggle">
                      <button className={viewMode === 'code' ? 'active' : ''} onClick={() => setViewMode('code')} title={t('codeView')}>
                        <Code size={14} />
                      </button>
                      <button className={viewMode === 'notebook' ? 'active' : ''} onClick={() => setViewMode('notebook')} title={t('notebookView')}>
                        <BookOpen size={14} />
                      </button>
                    </div>
                  </>
                )}
                <button
                  className="prereq-btn"
                  onClick={handleGetPrerequisites} 
                  disabled={isCurrentPrerequisitesLoading}
                >
                  {isCurrentPrerequisitesLoading ? t('generating') : currentPrerequisites ? <><Check size={14} /> {t('prerequisites')}</> : <><GraduationCap size={14} /> {t('prerequisites')}</>}
                </button>
                <button
                  type="button"
                  className={`review-toggle-btn ${showReview ? 'active' : ''}`}
                  onClick={handleToggleReview}
                  title={showReview ? t('closeReview') : t('reviewTitle')}
                >
                  {reviewing ? <Loader2 size={14} className="spin" /> : <ScanSearch size={14} />}
                  {t('reviewShortTitle')}
                  {reviewThreads.filter((thread) => thread.status !== 'handled' && !thread.stale && !thread.superseded).length > 0 && (
                    <span>{reviewThreads.filter((thread) => thread.status !== 'handled' && !thread.stale && !thread.superseded).length}</span>
                  )}
                </button>
                <button className={`chat-btn ${showChat ? 'active' : ''}`} onClick={() => setShowChat(!showChat)} ref={chatBtnRef}>
                  <MessageCircle size={14} /> {t('chatTitle')}
                </button>
                <button
                  ref={explainBtnRef}
                  className="explain-btn"
                  onClick={handleExplainFile} 
                  disabled={explaining || currentExplanation}
                  title={explaining && !isCurrentFileExplaining ? t('anotherFileExplaining') : ''}
                >
                  {isCurrentFileExplaining ? t('explainingNow') : currentExplanation ? <><Check size={14} /> {t('explained')}</> : <><Bot size={14} /> {t('aiExplain')}</>}
                </button>
              </div>
            </>
          )}
        </div>
        
        {viewMode !== 'prerequisites' && currentExplanation && (
          <div className={`file-summary ${!appIsDarkTheme ? 'light-theme' : ''}`}>
            <Lightbulb size={14} /> {currentExplanation.summary}
          </div>
        )}
        
        {loadingFilePath && codeFiles[activeFileIndex]?.path === loadingFilePath ? (
          <div className="editor-loading">
            <div className="loading-spinner"></div>
            <p>{t('fileLoading')}</p>
          </div>
        ) : viewMode === 'prerequisites' ? (
          <div className={`prerequisites-view ${!appIsDarkTheme ? 'light-theme' : ''}`} ref={editorRef}>
            {isCurrentPrerequisitesLoading ? (
              <div className="editor-loading">
                <div className="loading-spinner"></div>
                <p>{t('prerequisiteLoading')}</p>
              </div>
            ) : currentPrerequisites ? (
              currentPrerequisites.map((item, idx) => (
                <div key={idx} className="prereq-cell">
                  <div className="prereq-header">
                    <span className="prereq-number">[{idx + 1}]</span>
                    <span className="prereq-category" style={{ background: categoryConfig[item.category]?.color || '#666' }}>
                      {categoryConfig[item.category]?.label || item.category}
                    </span>
                    <span className="prereq-title-text">{item.title}</span>
                  </div>
                  <div className="prereq-description">{item.description}</div>
                  {item.code && (
                    <div className="prereq-code-wrapper">
                      <div className="prereq-code-header">
                        <span>{t('editableCode')}</span>
                        {item.runnable && (
                          <button 
                            className="run-btn" 
                            onClick={() => handleRunCode(getCode(idx, item.code), idx)}
                            disabled={runningIdx === idx}
                          >
                            <Play size={12} /> {runningIdx === idx ? t('running') : t('runCode')}
                          </button>
                        )}
                      </div>
                      <div className="prereq-code">
                        <Editor
                          height="auto"
                          language={item.codeLanguage || 'python'}
                          value={getCode(idx, item.code)}
                          theme={appIsDarkTheme ? 'vs-dark' : 'light'}
                          onChange={(value) => setEditedCodes(prev => ({ ...prev, [idx]: value }))}
                          onMount={(editor) => {
                            const contentHeight = Math.max(editor.getContentHeight(), 40);
                            editor.getDomNode().parentElement.style.height = `${contentHeight}px`;
                            editor.onDidContentSizeChange(() => {
                              const newHeight = Math.max(editor.getContentHeight(), 40);
                              editor.getDomNode().parentElement.style.height = `${newHeight}px`;
                              editor.layout();
                            });
                          }}
                          options={{
                            minimap: { enabled: false },
                            fontSize: 13,
                            lineHeight: 20,
                            lineNumbers: 'on',
                            lineNumbersMinChars: 3,
                            scrollBeyondLastLine: false,
                            wordWrap: 'on',
                            automaticLayout: true,
                            folding: false,
                            scrollbar: { vertical: 'hidden', horizontal: 'hidden', handleMouseWheel: false },
                            overviewRulerLanes: 0,
                          }}
                        />
                      </div>
                      {codeOutputs[idx] && (
                        <div className={`code-output ${codeOutputs[idx].success ? 'success' : 'error'}`}>
                          <div className="output-header">{codeOutputs[idx].success ? t('outputResult') : t('error')}</div>
                          <pre>{codeOutputs[idx].success ? codeOutputs[idx].output : codeOutputs[idx].error}</pre>
                          {codeOutputs[idx].explanation && (
                            <div className="output-explanation">{codeOutputs[idx].explanation}</div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <div className="prereq-empty">{t('prerequisiteEmpty')}</div>
            )}
            <button className="fullscreen-btn" onClick={toggleFullscreen} title={isFullscreen ? t('exitFullscreen') : t('fullscreen')}>
              {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          </div>
        ) : viewMode === 'notebook' && codeBlocks ? (
          <div className={`notebook-view ${!appIsDarkTheme ? 'light-theme' : ''}`} ref={editorRef}>
            {codeBlocks.map((block) => {
              return (
              <div key={block.idx} className="notebook-cell">
                <div className="cell-header">
                  <span className="cell-number">[{block.idx + 1}]</span>
                  <span className="cell-title">{block.title}</span>
                </div>
                {block.description && <div className="cell-description">{block.description}</div>}
                <div className="cell-code">
                  <Editor
                    height="auto"
                    language="python"
                    value={showComments ? block.code : stripComments(block.code)}
                    theme={appIsDarkTheme ? 'vs-dark' : 'light'}
                    onMount={(editor) => {
                      const contentHeight = Math.max(editor.getContentHeight(), 60);
                      editor.getDomNode().parentElement.style.height = `${contentHeight}px`;
                      editor.onDidContentSizeChange(() => {
                        const newHeight = Math.max(editor.getContentHeight(), 60);
                        editor.getDomNode().parentElement.style.height = `${newHeight}px`;
                        editor.layout();
                      });
                    }}
                    options={{
                      readOnly: true,
                      minimap: { enabled: false },
                      fontSize: 13,
                      lineHeight: 22,
                      lineNumbers: (num) => String(block.actualStartLine + num - 1),
                      scrollBeyondLastLine: false,
                      wordWrap: 'on',
                      automaticLayout: true,
                      folding: false,
                      lineDecorationsWidth: 10,
                      lineNumbersMinChars: 4,
                      scrollbar: { vertical: 'hidden', horizontal: 'hidden', handleMouseWheel: false, alwaysConsumeMouseWheel: false },
                      overviewRulerLanes: 0,
                      hideCursorInOverviewRuler: true,
                      overviewRulerBorder: false,
                      domReadOnly: true,
                    }}
                  />
                </div>
              </div>
              );
            })}
            {/* 调用关系浮窗仅在代码视图显示 */}
            <button className="fullscreen-btn" onClick={toggleFullscreen} title={isFullscreen ? t('exitFullscreen') : t('fullscreen')}>
              {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          </div>
        ) : (
          <div className={`editor-container ${!appIsDarkTheme ? 'light-theme' : ''}`} ref={editorRef}>
            <Editor
              height="100%"
              language={editorLanguage(currentFilePath)}
              value={codeFiles[activeFileIndex]?.content || ''}
              theme={appIsDarkTheme ? 'vs-dark' : 'light'}
              onMount={(editor, monaco) => {
                handleEditorMount(editor, monaco);
                monacoApiRef.current = monaco;
                setMountedEditor(editor);
              }}
              onUnmount={() => setMountedEditor(null)}
              options={{ readOnly: true, glyphMargin: true, minimap: { enabled: false }, fontSize: 14, lineNumbers: 'on', scrollBeyondLastLine: false, wordWrap: 'on', automaticLayout: true }}
            />
            {reviewLinePopover && (
              <ReviewLinePopover
                threads={reviewThreads.filter((thread) => (
                  reviewLinePopover.threadIds.includes(thread.id)
                  && !thread.stale
                  && !thread.superseded
                ))}
                line={reviewLinePopover.line}
                top={reviewLinePopover.top}
                bottom={reviewLinePopover.bottom}
                availableHeight={reviewLinePopover.availableHeight}
                busy={reviewBusy}
                replyingThreadId={replyingReviewThreadId}
                replyDrafts={reviewReplyDrafts}
                setReplyDraft={onSetReviewReplyDraft}
                onClose={() => setReviewLinePopover(null)}
                onOpenThread={(thread) => {
                  setReviewLinePopover(null);
                  onOpenReviewThread?.(thread);
                }}
                onAddComment={(scope) => {
                  setReviewLinePopover(null);
                  onAddReviewComment?.(scope);
                }}
                onReply={onReplyReviewThread}
                onSetVerdict={onSetReviewVerdict}
                onToggleHandled={onToggleReviewHandled}
              />
            )}
            {/* 调用关系浮窗 */}
            {callInfoPopup && (
              <div className="call-info-popup" style={{ top: 48, right: 16 }}>
                <div className="call-info-header">
                  <span className="call-info-func-name">
                    {callInfoPopup.data.className ? `${callInfoPopup.data.className}.` : ''}{callInfoPopup.funcName}
                  </span>
                  <button className="call-info-close" onClick={closeCallInfoPopup}><X size={14} /></button>
                </div>
                {callInfoPopup.data.description && (
                  <div className="call-info-desc">{callInfoPopup.data.description}</div>
                )}
                {callInfoPopup.data.params?.length > 0 && (
                  <div className="call-info-params">
                    {t('parameters')}: {callInfoPopup.data.params.join(', ')}
                  </div>
                )}
                {callInfoPopup.data.callsDetail?.length > 0 && (
                  <div className="call-info-section">
                    <div className="call-info-section-title">↓ {t('calls')}</div>
                    {callInfoPopup.data.callsDetail.map((fn, i) => (
                      <div key={i} className="call-info-item" onClick={() => navigateToFunction(fn)}>
                        <span className="call-info-item-name">{fn.className ? `${fn.className}.` : ''}{fn.name}</span>
                        <span className="call-info-item-file">{fn.file?.split('/').pop()}</span>
                      </div>
                    ))}
                  </div>
                )}
                {callInfoPopup.data.calledByDetail?.length > 0 && (
                  <div className="call-info-section">
                    <div className="call-info-section-title">↑ {t('calledBy')}</div>
                    {callInfoPopup.data.calledByDetail.map((fn, i) => (
                      <div key={i} className="call-info-item" onClick={() => navigateToFunction(fn)}>
                        <span className="call-info-item-name">{fn.className ? `${fn.className}.` : ''}{fn.name}</span>
                        <span className="call-info-item-file">{fn.file?.split('/').pop()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* 选中代码浮动操作按钮 - 固定在右侧竖直排列 */}
            {selectedCode && selectionWidget && (
              <div className="selection-actions">
                <button
                  className="selection-action-btn comment"
                  onClick={handleAddReviewComment}
                  title={t('addReviewComment')}
                >
                  <MessageSquarePlus size={12} /> {t('addComment')}
                </button>
                <button
                  className="selection-action-btn review"
                  onClick={handleReviewSelectedCode}
                  disabled={reviewBusy}
                  title={t('reviewSelection')}
                >
                  {reviewBusy ? <Loader2 size={12} className="spin" /> : <ScanSearch size={12} />} {t('reviewSelectionShort')}
                </button>
                <button 
                  className="selection-action-btn run" 
                  onClick={handleRunSelection}
                  disabled={selectionRunning}
                  title={t('runSelection')}
                >
                  {selectionRunning ? <Loader2 size={12} className="spin" /> : `▶ ${t('runCode')}`}
                </button>
                <button 
                  className="selection-action-btn visualize" 
                  onClick={handleVisualize}
                  title={t('visualizeSelection')}
                >
                  {t('visualize')}
                </button>
                <button 
                  className="selection-action-btn ask" 
                  onClick={handleAskAI}
                  title={t('askAISelection')}
                >
                  {t('askAI')}
                </button>
              </div>
            )}
            <button className="fullscreen-btn" onClick={toggleFullscreen} title={isFullscreen ? t('exitFullscreen') : t('fullscreen')}>
              {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          </div>
        )}
      </div>
      {showRun && (
        <RunPanel
          code={codeFiles[activeFileIndex]?.content || ''}
          filePath={codeFiles[activeFileIndex]?.path || ''}
          externalResult={selectionResult}
          isExternalRunning={selectionRunning}
          isDarkTheme={appIsDarkTheme}
          onClose={() => { setShowRun(false); setSelectionResult(null); }}
        />
      )}
      {/* 可视化弹窗 */}
      {vizData && (
        <TensorVisualizer data={vizData} onClose={() => setVizData(null)} />
      )}
      {/* 不可可视化提示 */}
      {vizError && (
        <div className="viz-error-overlay" onClick={() => setVizError('')}>
          <div className="viz-error-modal" onClick={e => e.stopPropagation()}>
            <div className="viz-error-header">
              <BarChart3 size={18} />
              <span>{t('visualizationHint')}</span>
              <button onClick={() => setVizError('')}><X size={16} /></button>
            </div>
            <div className="viz-error-body">{vizError}</div>
          </div>
        </div>
      )}
    </div>
  );
}
