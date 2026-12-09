import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import axios from "axios";
import { ArrowRight, LoaderCircle, Send, Sparkles } from "lucide-react";
import { get, post } from "@/api/interceptor";
import Dialog, {
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/Dialog";
import useAuthStore from "@/store/auth";
import { activeNavigation, visibleNavigation } from "@/components/navigation/navigationConfig";
import { findManualTopic, manualTopics, type ManualTopic } from "./manual";
import { relatedManualPages, visibleManualLinks } from "./manualLinks";

const EXAMPLES = [
  "Bagaimana cara membuat PR?",
  "Bagaimana cara menerima barang dari PO?",
  "Di mana saya cek invoice supplier dan pembayaran?",
  "Bagaimana cara mencari transaksi di General Ledger?",
];

type Turn = { question: string; answer: string; source?: string; topic?: string };
const chapters = [...new Set(manualTopics.map((topic) => topic.chapter))];

function requestError(error: unknown) {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 403) return "Asisten AI sedang tidak tersedia untuk akun ini.";
  if (status === 429) return "Batas penggunaan tercapai. Tunggu sebentar sebelum mencoba kembali.";
  if (status === 504) return "Jawaban terlalu lama. Coba kirim ulang pertanyaan.";
  return "Jawaban belum dapat dimuat. Coba lagi.";
}

export default function AssistantChat() {
  const username = useAuthStore((state) => state.user?.username);
  const { data } = useQuery({
    queryKey: ["assistant-status", username],
    queryFn: ({ signal }) => get<{ enabled: boolean }>("/assistant/status", { signal }),
    enabled: Boolean(username),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  return data?.enabled ? <ChatDialog key={username} /> : null;
}

function ChatDialog() {
  const { pathname, search } = useLocation();
  const user = useAuthStore((state) => state.user);
  const navigation = visibleNavigation(user);
  const visibleLinks = visibleManualLinks(navigation);
  const pageTitle = activeNavigation(navigation, pathname, search)?.child.title;
  const pageGuide = pageTitle ? findManualTopic(pageTitle) : undefined;
  const [open, setOpen] = useState(false);
  const [chapter, setChapter] = useState("");
  const [history, setHistory] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const conversation = useRef<HTMLDivElement>(null);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    const list = conversation.current;
    if (list) list.scrollTop = chapter ? 0 : list.scrollHeight;
  }, [open, history, pendingQuestion, chapter]);

  function showTopic(question: string, topic: ManualTopic) {
    setHistory((previous) => [...previous, {
      question,
      answer: topic.answer,
      source: `${topic.chapter} · ${topic.title}`,
      topic: topic.title,
    }]);
    setDraft("");
    setChapter("");
    setError("");
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question || request.current) return;

    const topic = findManualTopic(question);
    if (topic) {
      showTopic(question, topic);
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setPendingQuestion(question);
    setError("");

    try {
      const reply = await post<{ answer: string }>("/assistant/chat", {
        question,
        history: history.slice(-6).map(({ question, answer }) => ({ question, answer })),
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setHistory((previous) => [...previous, { question, answer: reply.answer }]);
      setDraft("");
    } catch (cause) {
      if (!controller.signal.aborted) setError(requestError(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setPendingQuestion("");
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label="Asisten AI"
          title="Asisten AI"
          className="flex shrink-0 items-center gap-1.5 rounded-lg p-2 text-emerald-800 hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#086B5A]"
        >
          <Sparkles size={18} aria-hidden="true" />
          <span className="hidden text-xs font-semibold xl:inline">Asisten AI</span>
        </button>
      </DialogTrigger>
      <DialogContent className="h-[min(42rem,calc(100dvh-2rem))] max-w-lg">
        <div className="shrink-0 border-b border-slate-200 px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Sparkles size={18} className="text-emerald-700" aria-hidden="true" />
            Asisten AI HMM Connect
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs text-slate-600">
            Panduan menu dan alur kerja HMM Connect.
          </DialogDescription>
          <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={Boolean(pendingQuestion)}
            aria-expanded={Boolean(chapter)}
            aria-controls="assistant-manual-topics"
            className="text-xs font-medium text-emerald-800 underline-offset-2 hover:underline"
            onClick={() => setChapter((current) => current ? "" : (chapters[0] ?? ""))}
          >
            Jelajahi panduan
          </button>
          {history.length > 0 && (
            <button
              type="button"
              disabled={Boolean(pendingQuestion)}
              className="text-xs font-medium text-emerald-800 underline-offset-2 hover:underline disabled:opacity-50"
              onClick={() => { setHistory([]); setDraft(""); setChapter(""); setError(""); }}
            >
              Percakapan baru
            </button>
          )}
          </div>
        </div>

        <div ref={conversation} className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50 px-4 py-4 sm:px-5">
          {chapter && (
            <div id="assistant-manual-topics" className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
              <label className="block text-xs font-medium text-slate-700">
                Bagian panduan
                <select className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm" value={chapter} onChange={(event) => setChapter(event.target.value)}>
                  {chapters.map((name) => <option key={name}>{name}</option>)}
                </select>
              </label>
              <ul className="space-y-1">
                {manualTopics.filter((topic) => topic.chapter === chapter).map((topic) => (
                  <li key={topic.title}>
                    <button type="button" className="w-full rounded px-2 py-1.5 text-left text-sm text-emerald-900 hover:bg-emerald-50" onClick={() => showTopic(topic.title, topic)}>
                      {topic.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {history.length === 0 && !pendingQuestion && !chapter && (
            <ul className="space-y-2">
              {pageGuide && (
                <li>
                  <button type="button" className="w-full rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-left text-sm font-medium text-emerald-900 hover:bg-emerald-100" onClick={() => showTopic(pageGuide.title, pageGuide)}>
                    Panduan halaman ini · {pageGuide.title}
                  </button>
                </li>
              )}
              {EXAMPLES.map((question) => (
                <li key={question}>
                  <button
                    type="button"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm text-slate-700 hover:border-emerald-500 hover:bg-emerald-50"
                    onClick={() => { setDraft(question); setError(""); }}
                  >
                    {question}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div role="log" aria-label="Percakapan" className="space-y-4">
            {history.map(({ question, answer, source, topic }, index) => (
              <div key={index} className="space-y-2">
                <UserMessage question={question} />
                <div className="max-w-[95%] whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm leading-relaxed text-slate-800">
                  <span className="sr-only">Asisten AI. </span>{answer}
                  {topic && relatedManualPages(topic, visibleLinks).map(({ title, url }) => (
                    <Link
                      key={url}
                      to={url}
                      onClick={() => setOpen(false)}
                      className="mt-2 flex w-fit items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                    >
                      Buka {title}
                      <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  ))}
                  {source && <p className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-600">{source}</p>}
                </div>
              </div>
            ))}
            {pendingQuestion && <UserMessage question={pendingQuestion} />}
          </div>
          {pendingQuestion && (
            <div role="status" className="flex items-center gap-2 text-sm text-slate-600">
              <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
              Menyiapkan jawaban…
            </div>
          )}
        </div>

        <form
          onSubmit={send}
          className="!flex-none gap-2 border-t border-slate-200 p-4"
        >
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex items-end gap-2">
            <textarea
              aria-label="Pertanyaan"
              aria-describedby="assistant-privacy"
              placeholder="Tulis pertanyaan…"
              rows={2}
              maxLength={1500}
              value={draft}
              readOnly={Boolean(pendingQuestion)}
              onChange={(event) => setDraft(event.target.value)}
              className="min-w-0 flex-1 resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-700 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-700"
            />
            <button
              type="submit"
              aria-label="Kirim pertanyaan"
              disabled={!draft.trim() || Boolean(pendingQuestion)}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#086B5A] text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 disabled:opacity-50"
            >
              <Send size={17} aria-hidden="true" />
            </button>
          </div>
          <p id="assistant-privacy" className="text-xs text-slate-600">
            Tanyakan menu atau langkah kerja. Hindari data transaksi, data pribadi, dan kata sandi.
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UserMessage({ question }: { question: string }) {
  return (
    <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-xl bg-emerald-100 px-3 py-2 text-sm leading-relaxed text-emerald-950">
      <span className="sr-only">Anda. </span>{question}
    </p>
  );
}
