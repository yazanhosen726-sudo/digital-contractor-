import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageSquareText, RotateCcw, Send, Square } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import {
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_CHARS,
  type AssistantMessage,
} from '@/lib/assistant';
import { useLanguage } from '@/lib/language';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';

const ASSISTANT_WORKER_URL = 'https://plain-math-7950.yazanhosen726.workers.dev';

const ASSISTANT_STARTER_PROMPTS = [
  'Summarize budget, actual cost, and open commitments.',
  'What drawings and unverified measurements exist?',
  'Which project modules are currently unavailable?',
] as const;

type ChatEntry = AssistantMessage & {
  id: string;
  status?: 'streaming' | 'complete' | 'aborted';
};

/**
 * Builds the request history from completed alternating user/assistant pairs
 * followed by the newly submitted user message.
 * Unanswered or interrupted prior user turns stay visible in the UI with their
 * error/status message, but are excluded here so Gemini never merges two
 * separate user turns into one combined prompt.
 */
function buildConversationHistory(
  existingEntries: ChatEntry[],
  nextUserEntry: ChatEntry,
): AssistantMessage[] {
  const paired: AssistantMessage[] = [];
  for (let i = 0; i < existingEntries.length - 1; i += 1) {
    const userMsg = existingEntries[i];
    const assistantMsg = existingEntries[i + 1];
    if (
      userMsg &&
      assistantMsg &&
      userMsg.role === 'user' &&
      assistantMsg.role === 'assistant' &&
      assistantMsg.status === 'complete' &&
      assistantMsg.content.trim().length > 0
    ) {
      paired.push({ role: 'user', content: userMsg.content });
      paired.push({ role: 'assistant', content: assistantMsg.content });
      i += 1;
    }
  }

  const combined: AssistantMessage[] = [
    ...paired,
    { role: 'user', content: nextUserEntry.content },
  ];
  const trimmed = combined.slice(-MAX_HISTORY_MESSAGES);
  const firstUserIdx = trimmed.findIndex((item) => item.role === 'user');
  return firstUserIdx === -1 ? [{ role: 'user', content: nextUserEntry.content }] : trimmed.slice(firstUserIdx);
}

type ProjectAssistantController = {
  entries: ChatEntry[];
  draft: string;
  setDraft: (value: string) => void;
  streaming: boolean;
  error: string | null;
  sendMessage: (rawText: string) => Promise<void>;
  stopStreaming: () => void;
  clearConversation: () => void;
};

function statusErrorMessage(status: number, serverMessage: string | null, t: (text: string) => string): string {
  if (status === 401) return t('Sign in again to use the project assistant.');
  if (status === 402) return t('AI assistant is paused because AI credits are exhausted.');
  if (status === 429) return t('AI assistant is rate-limited. Wait a moment and try again.');
  if (status === 404) return t('Project not found or not accessible.');
  return serverMessage || t('The AI assistant could not answer right now. Please try again.');
}

function useProjectAssistant(projectId: string): ProjectAssistantController {
  const { t } = useLanguage();
  const [entries, setEntriesState] = useState<ChatEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entriesRef = useRef<ChatEntry[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const requestSeqRef = useRef(0);
  const projectIdRef = useRef(projectId);

  const updateEntries = useCallback((updater: (prev: ChatEntry[]) => ChatEntry[]) => {
    const next = updater(entriesRef.current);
    entriesRef.current = next;
    setEntriesState(next);
  }, []);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      inFlightRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const stopStreaming = useCallback(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    updateEntries((prev) =>
      prev
        .map((item) =>
          item.role === 'assistant' && item.status === 'streaming'
            ? item.content.trim().length > 0
              ? { ...item, status: 'aborted' as const }
              : null
            : item,
        )
        .filter((item): item is ChatEntry => item !== null),
    );
    setStreaming(false);
  }, [updateEntries]);

  const clearConversation = useCallback(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    entriesRef.current = [];
    setEntriesState([]);
    setStreaming(false);
    setError(null);
  }, []);

  useEffect(() => {
    if (projectIdRef.current !== projectId) {
      projectIdRef.current = projectId;
      clearConversation();
      setDraft('');
    }
  }, [projectId, clearConversation]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const content = rawText.trim();
      if (!content || inFlightRef.current) return;
      if (content.length > MAX_MESSAGE_CHARS) {
        setError(t('Message is too long.'));
        return;
      }

      inFlightRef.current = true;
      const myRequestId = ++requestSeqRef.current;
      const requestProjectId = projectId;
      const isActive = () =>
        requestSeqRef.current === myRequestId && projectIdRef.current === requestProjectId;

      setError(null);
      const userEntry: ChatEntry = { id: crypto.randomUUID(), role: 'user', content };
      const assistantId = crypto.randomUUID();
      const historyForRequest = buildConversationHistory(entriesRef.current, userEntry);

      updateEntries((prev) => [
        ...prev,
        userEntry,
        { id: assistantId, role: 'assistant', content: '', status: 'streaming' },
      ]);
      setDraft('');
      setStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!isActive()) return;

        const token = sessionData.session?.access_token;
        if (!token) {
          updateEntries((prev) => prev.filter((item) => item.id !== assistantId));
          setError(t('Sign in again to use the project assistant.'));
          return;
        }

        const response = await fetch(ASSISTANT_WORKER_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ projectId: requestProjectId, messages: historyForRequest }),
          signal: controller.signal,
        });
        if (!isActive()) return;

        if (!response.ok) {
          let serverMessage: string | null = null;
          try {
            const body = (await response.json()) as { error?: unknown };
            if (typeof body.error === 'string') serverMessage = body.error;
          } catch {
            serverMessage = null;
          }
          if (!isActive()) return;
          updateEntries((prev) => prev.filter((item) => item.id !== assistantId));
          setError(statusErrorMessage(response.status, serverMessage, t));
          return;
        }

        if (!response.body) {
          updateEntries((prev) => prev.filter((item) => item.id !== assistantId));
          setError(t('The AI assistant could not answer right now. Please try again.'));
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let accumulated = '';
        let hasRenderedFirstChunk = false;
        let rafId: number | null = null;

        const commitSnapshot = (text: string, status: ChatEntry['status'] = 'streaming') => {
          if (!isActive()) return;
          updateEntries((prev) =>
            prev.map((item) => (item.id === assistantId ? { ...item, content: text, status } : item)),
          );
        };

        const cancelPendingFrame = () => {
          if (rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
        };

        try {
          while (true) {
            if (!isActive()) break;
            const { done, value } = await reader.read();
            if (done || !isActive()) break;
            if (!value) continue;
            accumulated += decoder.decode(value, { stream: true });
            if (!hasRenderedFirstChunk && accumulated.length > 0) {
              hasRenderedFirstChunk = true;
              commitSnapshot(accumulated, 'streaming');
              continue;
            }
            if (typeof requestAnimationFrame === 'function') {
              if (rafId === null) {
                rafId = requestAnimationFrame(() => {
                  rafId = null;
                  commitSnapshot(accumulated, 'streaming');
                });
              }
            } else {
              commitSnapshot(accumulated, 'streaming');
            }
          }
        } finally {
          cancelPendingFrame();
          try {
            reader.releaseLock();
          } catch {
            // Ignore lock release errors after cancellation.
          }
        }

        if (!isActive()) return;

        accumulated += decoder.decode();
        if (!accumulated.trim()) {
          updateEntries((prev) => prev.filter((item) => item.id !== assistantId));
          setError(t('The AI assistant returned an empty response. Please try again.'));
        } else {
          commitSnapshot(accumulated, 'complete');
        }
      } catch (err) {
        if (!isActive() || controller.signal.aborted) {
          if (isActive()) {
            updateEntries((prev) =>
              prev
                .map((item) =>
                  item.id === assistantId
                    ? item.content.trim().length > 0
                      ? { ...item, status: 'aborted' as const }
                      : null
                    : item,
                )
                .filter((item): item is ChatEntry => item !== null),
            );
          }
          return;
        }
        updateEntries((prev) => prev.filter((item) => item.id !== assistantId));
        setError(err instanceof Error ? err.message : t('Could not reach the AI assistant. Try again.'));
      } finally {
        if (isActive()) {
          abortRef.current = null;
          inFlightRef.current = false;
          setStreaming(false);
        }
      }
    },
    [projectId, t, updateEntries],
  );

  return {
    entries,
    draft,
    setDraft,
    streaming,
    error,
    sendMessage,
    stopStreaming,
    clearConversation,
  };
}

export function ProjectAssistantDrawer({
  projectId,
  projectName,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}: {
  projectId: string;
  projectName: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
  const { language, t } = useLanguage();
  const [internalOpen, setInternalOpen] = useState(false);
  const assistant = useProjectAssistant(projectId);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const scrollEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({
        behavior: assistant.streaming ? 'auto' : 'smooth',
        block: 'end',
      });
    }
  }, [assistant.entries, assistant.streaming, open]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void assistant.sendMessage(assistant.draft);
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {!hideTrigger && (
        <SheetTrigger asChild>
          <button
            type="button"
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-dc-ink px-4 text-xs font-semibold text-dc-surface shadow-dc-card transition hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dc-bronze"
          >
            <MessageSquareText className="size-3.5 text-dc-bronze-light" aria-hidden="true" />
            <span>{t('Ask assistant')}</span>
          </button>
        </SheetTrigger>
      )}

      <SheetContent
        side={language === 'ar' ? 'left' : 'right'}
        className="flex h-[100dvh] w-full flex-col gap-0 border-dc-ink/10 bg-dc-canvas p-0 sm:max-w-md"
      >
        <SheetHeader className="border-b border-dc-ink/10 bg-dc-surface px-5 py-4 text-start pe-12">
          <div className="flex items-center justify-between gap-2">
            <SheetTitle className="flex items-center gap-2 text-base font-bold text-dc-ink">
              <MessageSquareText className="size-4 text-dc-bronze" aria-hidden="true" />
              {t('Project assistant')}
            </SheetTitle>
            {assistant.entries.length > 0 && (
              <button
                type="button"
                onClick={assistant.clearConversation}
                className="inline-flex items-center gap-1 rounded-full bg-dc-ivory px-2.5 py-1 text-[11px] font-semibold text-dc-muted transition hover:text-dc-ink"
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                {t('Clear')}
              </button>
            )}
          </div>
          <SheetDescription className="truncate text-xs text-dc-muted">
            <bdi>{projectName}</bdi> · {t('Read-only · This session only')}
          </SheetDescription>
        </SheetHeader>

        <div className="border-b border-dc-ink/8 bg-dc-ivory/70 px-5 py-2.5 text-[11px] leading-relaxed text-dc-muted">
          {t('Answers use only this project’s available records. Unverified drawing evidence is clearly separated from approved quantities. No changes are saved.')}
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {assistant.entries.length === 0 ? (
            <div className="space-y-3 pt-2">
              <p className="text-xs font-medium text-dc-muted">{t('Try asking:')}</p>
              <div className="flex flex-col gap-2">
                {ASSISTANT_STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={assistant.streaming}
                    onClick={() => void assistant.sendMessage(t(prompt))}
                    className="rounded-[14px] bg-dc-surface px-3.5 py-2.5 text-start text-xs font-medium text-dc-ink shadow-[0_1px_2px_rgb(20_20_20/0.05)] transition hover:bg-dc-ivory disabled:opacity-50"
                  >
                    {t(prompt)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            assistant.entries.map((entry) => (
              <div
                key={entry.id}
                className={`flex ${entry.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[88%] whitespace-pre-wrap break-words rounded-[16px] px-3.5 py-2.5 text-sm leading-relaxed ${
                    entry.role === 'user'
                      ? 'bg-dc-ink text-dc-surface'
                      : 'bg-dc-surface text-dc-ink shadow-dc-card'
                  }`}
                >
                  {entry.content ? (
                    <bdi>{entry.content}</bdi>
                  ) : (
                    <span className="text-xs text-dc-muted">{t('Thinking…')}</span>
                  )}
                </div>
              </div>
            ))
          )}

          {assistant.error && (
            <p
              role="alert"
              className="rounded-[14px] border border-dc-danger/30 bg-dc-danger/5 px-3.5 py-2.5 text-xs text-dc-danger"
            >
              {assistant.error}
            </p>
          )}
          <div ref={scrollEndRef} />
        </div>

        <form onSubmit={handleSubmit} className="border-t border-dc-ink/10 bg-dc-surface p-3.5">
          <div className="flex items-end gap-2">
            <Textarea
              value={assistant.draft}
              onChange={(event) => assistant.setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void assistant.sendMessage(assistant.draft);
                }
              }}
              placeholder={t('Ask about this project…')}
              aria-label={t('Ask about this project…')}
              maxLength={MAX_MESSAGE_CHARS}
              rows={2}
              disabled={assistant.streaming}
              className="min-h-[44px] flex-1 resize-none rounded-[14px] bg-dc-ivory px-3 py-2 text-sm text-dc-ink shadow-none focus-visible:bg-dc-surface"
            />
            {assistant.streaming ? (
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('Stop')}
                onClick={assistant.stopStreaming}
                className="size-11 shrink-0 rounded-full border-dc-ink/15"
              >
                <Square className="size-4" aria-hidden="true" />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon"
                disabled={!assistant.draft.trim()}
                aria-label={t('Send')}
                className="size-11 shrink-0 rounded-full bg-dc-ink text-dc-surface hover:bg-dc-ink/90"
              >
                <Send className="size-4 rtl:rotate-180" aria-hidden="true" />
              </Button>
            )}
          </div>
          <p className="mt-1.5 text-[10px] text-dc-muted">
            {t('Context capped to this project and the latest 8 messages.')}
          </p>
        </form>
      </SheetContent>
    </Sheet>
  );
}

