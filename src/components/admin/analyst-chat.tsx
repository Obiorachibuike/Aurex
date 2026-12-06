"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Bot, RefreshCw, Send } from "lucide-react";
import { ErrorAlert, extractApiError } from "@/components/ui/error-alert";
import { cn } from "@/lib/utils";

type Message = { role: "user" | "assistant"; content: string; provider?: string | null };
type Conversation = { id: string; title: string; updatedAt: string };

const SUGGESTIONS = [
  "How much revenue did I make this month?",
  "Compare this month with last month",
  "Which products sold the most?",
  "What should I reorder?",
  "How much do customers owe?",
  "Which branch performs best?",
  "What is my profit and loss this month?",
  "Show me anything unusual that needs a look",
];

/**
 * AI business analyst chat.
 *
 * Every answer the assistant gives comes from a server-side tool call against real records; the
 * model never sees raw SQL or another branch's data. When no AI provider is configured the same
 * tools answer through the deterministic engine, so the numbers are available either way.
 */
export function AnalystChat({ providerConfigured, provider }: { providerConfigured: boolean; provider: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<ReturnType<typeof extractApiError> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  /** Reads the analyst state. Returns data instead of setting it, so callers decide when to render. */
  const fetchAnalystState = useCallback(async (id?: string | null) => {
    const res = await fetch(id ? `/api/analyst?conversationId=${id}` : "/api/analyst", { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { error: extractApiError(body, "Could not load the analyst."), messages: null, conversations: null };
    return {
      error: null,
      messages: Array.isArray(body.messages) ? (body.messages as Message[]) : null,
      conversations: Array.isArray(body.conversations) ? (body.conversations as Conversation[]) : null,
    };
  }, []);

  const applyAnalystState = useCallback((result: Awaited<ReturnType<typeof fetchAnalystState>>) => {
    setError(result.error);
    if (result.messages) setMessages(result.messages);
    if (result.conversations) setConversations(result.conversations);
  }, []);

  const load = useCallback(
    async (id?: string | null) => {
      applyAnalystState(await fetchAnalystState(id));
    },
    [applyAnalystState, fetchAnalystState],
  );

  // The first load is applied in the response callback, not in the effect body, and is dropped
  // if the panel unmounts before the answer arrives.
  useEffect(() => {
    let cancelled = false;
    void fetchAnalystState().then((result) => {
      if (!cancelled) applyAnalystState(result);
    });
    return () => {
      cancelled = true;
    };
  }, [applyAnalystState, fetchAnalystState]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pending]);

  const send = useCallback(
    (text: string, id: string | null) => {
      const trimmed = text.trim();
      if (!trimmed || pending) return;
      setDraft("");
      setError(null);
      setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
      start(async () => {
        const res = await fetch("/api/analyst", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: trimmed, conversationId: id ?? undefined }),
        });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          setError(extractApiError(body, "The analyst could not answer that."));
          setMessages((prev) => prev.slice(0, -1));
          return;
        }
        setConversationId(typeof body.conversationId === "string" ? body.conversationId : id);
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: typeof body.reply === "string" ? body.reply : "I could not form an answer.",
            provider: typeof body.provider === "string" ? body.provider : null,
          },
        ]);
        void load();
      });
    },
    [pending, load],
  );

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_260px]">
      <div className="panel flex min-h-[520px] flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Bot className="size-4 text-gold-bright" aria-hidden />
            <h2 className="font-semibold">Business analyst</h2>
          </div>
          <span className="text-xs text-faint">
            {providerConfigured ? `Provider: ${provider}` : "No AI provider configured — answering from your records directly"}
          </span>
        </div>

        {error ? <div className="px-5 pt-4"><ErrorAlert error={error} onRetry={() => void load(conversationId)} /></div> : null}

        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!messages.length ? (
            <div className="py-8 text-center">
              <p className="text-sm text-muted">Ask about your actual AVALON data. Every figure comes from a real record.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="btn btn-outline btn-sm" onClick={() => send(s, conversationId)} disabled={pending}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {messages.map((m, i) => (
            <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
              <div
                className={cn(
                  "max-w-[85%] whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-sm",
                  m.role === "user" ? "bg-gold/15 text-foreground" : "border border-line bg-card",
                )}
              >
                {m.content}
                {m.role === "assistant" && m.provider && m.provider !== "builtin" ? (
                  <span className="mt-1 block text-[10px] uppercase tracking-wide text-faint">{m.provider}</span>
                ) : null}
              </div>
            </div>
          ))}

          {pending ? (
            <div className="flex justify-start">
              <div className="rounded-xl border border-line bg-card px-3.5 py-2.5 text-sm text-muted">Looking that up in your records…</div>
            </div>
          ) : null}
        </div>

        <form
          className="flex items-end gap-2 border-t border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft, conversationId);
          }}
        >
          <label className="sr-only" htmlFor="analyst-input">Ask the business analyst</label>
          <textarea
            id="analyst-input"
            className="input max-h-40 min-h-11 flex-1 resize-y"
            rows={1}
            value={draft}
            maxLength={1500}
            placeholder="e.g. How much revenue did I make this month?"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(draft, conversationId);
              }
            }}
          />
          <button type="submit" className="btn btn-gold" disabled={pending || !draft.trim()} aria-busy={pending}>
            {pending ? <RefreshCw className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
            <span className="sr-only sm:not-sr-only">{pending ? "Thinking" : "Ask"}</span>
          </button>
        </form>
      </div>

      <aside className="panel">
        <div className="border-b border-line px-4 py-3.5">
          <h2 className="font-semibold">Conversations</h2>
          <button
            type="button"
            className="link mt-1 text-xs"
            onClick={() => {
              setConversationId(null);
              setMessages([]);
            }}
          >
            Start a new question
          </button>
        </div>
        <ul className="max-h-96 overflow-y-auto p-2">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={cn("w-full rounded-lg px-3 py-2 text-left text-sm", conversationId === c.id ? "bg-gold/10" : "hover:bg-white/5")}
                onClick={() => {
                  setConversationId(c.id);
                  void load(c.id);
                }}
              >
                <span className="block truncate">{c.title || "Untitled"}</span>
                <span className="block text-xs text-faint">{new Date(c.updatedAt).toLocaleString("en-NG")}</span>
              </button>
            </li>
          ))}
          {!conversations.length ? <li className="px-3 py-6 text-center text-sm text-muted">No conversations yet.</li> : null}
        </ul>
      </aside>
    </div>
  );
}
