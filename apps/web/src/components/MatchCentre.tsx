'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Flame,
  LogIn,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Play,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Trophy,
  WifiOff,
  Zap,
} from 'lucide-react';
import type {
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchInfo,
  Prediction,
  PredictionBucket,
  Scoreboard,
  User,
} from '@/lib/types';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4001';
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:4001';
const MATCH_ID = 'demo';

type Tab = 'live' | 'predict' | 'chat' | 'ask';
type ConnStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

function ballBadgeClass(ball: { isWicket: boolean; batRuns: number; extraType: string | null }) {
  if (ball.isWicket) return 'bg-rose-600 text-white';
  if (ball.batRuns === 6) return 'bg-amber-500 text-slate-950 font-extrabold';
  if (ball.batRuns === 4) return 'bg-emerald-600 text-white font-bold';
  if (ball.extraType) return 'bg-indigo-100 text-indigo-800 border border-indigo-200';
  return 'bg-slate-100 text-slate-700';
}

function ballShortLabel(ball: Ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.runs > 1 ? `${ball.runs}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.runs > 1 ? `${ball.runs}Nb` : 'Nb';
  if (ball.extraType === 'bye') return `${ball.runs}B`;
  if (ball.extraType === 'legbye') return `${ball.runs}Lb`;
  return String(ball.batRuns);
}

export function MatchCentre() {
  const [activeTab, setActiveTab] = useState<Tab>('live');
  const [desktopSideTab, setDesktopSideTab] = useState<'chat' | 'ask'>('chat');

  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [scoreboard, setScoreboard] = useState<Scoreboard | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  const [loading, setLoading] = useState(true);
  const [connStatus, setConnStatus] = useState<ConnStatus>('connecting');
  const [caughtUpBanner, setCaughtUpBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Auth
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Prediction state
  const [predStatus, setPredStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [submittingPred, setSubmittingPred] = useState(false);

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatFeedback, setChatFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [sendingChat, setSendingChat] = useState(false);

  // Ball-by-ball feed compact toggle (default: current over only)
  const [showAllBalls, setShowAllBalls] = useState(false);

  // Ask the Match state
  const [askInput, setAskInput] = useState('');
  const [askHistory, setAskHistory] = useState<Array<{ q: string; a: string; grounded: boolean }>>([]);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  // Wicket push notification opt-in
  const [wicketAlerts, setWicketAlerts] = useState(false);
  const wicketAlertsRef = useRef(false);
  wicketAlertsRef.current = wicketAlerts;

  const lastSeqRef = useRef<number>(0);
  const wsRef = useRef<WebSocket | null>(null);
  const retryCountRef = useRef(0);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Register Service Worker for offline PWA scorecard
  useEffect(() => {
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  // Restore saved auth + offline scorecard snapshot
  useEffect(() => {
    const savedToken = localStorage.getItem('kb_token');
    const savedUser = localStorage.getItem('kb_user');
    if (savedToken && savedUser) {
      setToken(savedToken);
      try {
        setUser(JSON.parse(savedUser) as User);
      } catch {
        localStorage.removeItem('kb_user');
      }
    }

    const cachedSb = localStorage.getItem(`kb_sb_${MATCH_ID}`);
    if (cachedSb) {
      try {
        setScoreboard(JSON.parse(cachedSb) as Scoreboard);
      } catch {
        // ignore bad cache
      }
    }
    const cachedSeq = Number(localStorage.getItem(`kb_seq_${MATCH_ID}`) || '0');
    if (cachedSeq > 0) lastSeqRef.current = cachedSeq;
  }, []);

  const persistSnapshot = useCallback((sb: Scoreboard, seq: number) => {
    localStorage.setItem(`kb_sb_${MATCH_ID}`, JSON.stringify(sb));
    localStorage.setItem(`kb_seq_${MATCH_ID}`, String(seq));
  }, []);

  const fetchInitialData = useCallback(async (authToken?: string | null) => {
    try {
      const [matchRes, lbRes, chatRes] = await Promise.all([
        fetch(`${API_URL}/api/matches/${MATCH_ID}`),
        fetch(`${API_URL}/api/matches/${MATCH_ID}/leaderboard`),
        fetch(`${API_URL}/api/matches/${MATCH_ID}/chat`),
      ]);

      if (!matchRes.ok) throw new Error('Unable to reach Krikbuzz Live API.');

      const matchData = (await matchRes.json()) as {
        match: MatchInfo;
        scoreboard: Scoreboard;
        summaries: InningsSummary[];
      };
      setMatch(matchData.match);
      setScoreboard(matchData.scoreboard);
      setSummaries(matchData.summaries || []);
      setErrorMsg(null);

      if (lbRes.ok) {
        const lbData = (await lbRes.json()) as { leaderboard: LeaderboardEntry[] };
        setLeaderboard(lbData.leaderboard);
      }
      if (chatRes.ok) {
        const chatData = (await chatRes.json()) as { messages: ChatMessage[] };
        setChatMessages(chatData.messages);
      }

      if (authToken) {
        const predRes = await fetch(`${API_URL}/api/matches/${MATCH_ID}/predictions/me`, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (predRes.ok) {
          const predData = (await predRes.json()) as { predictions: Prediction[] };
          setMyPredictions(predData.predictions);
        }
      }
    } catch {
      setErrorMsg('Showing cached offline scorecard. Reconnecting when network returns.');
      setConnStatus('offline');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchInitialData(token);
  }, [fetchInitialData, token]);

  // Resilient WebSocket connection with ?since=<lastSeq> replay & jittered backoff
  const connectWs = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const since = lastSeqRef.current;
    const isReconnect = retryCountRef.current > 0;
    setConnStatus(isReconnect ? 'reconnecting' : 'connecting');

    const ws = new WebSocket(`${WS_URL}/ws?matchId=${MATCH_ID}&since=${since}`);
    wsRef.current = ws;
    let replayedCount = 0;

    ws.onopen = () => {
      setConnStatus('live');
      setErrorMsg(null);
      retryCountRef.current = 0;
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string);

        if (msg.type === 'reset') {
          lastSeqRef.current = 0;
          localStorage.setItem(`kb_seq_${MATCH_ID}`, '0');
          setBalls([]);
          setMyPredictions([]);
          setSummaries([]);
          return;
        }

        if (msg.type === 'ball') {
          const incoming: Ball = msg.ball;
          const sb: Scoreboard = msg.scoreboard;

          if (incoming.seq > lastSeqRef.current) {
            if (isReconnect && incoming.seq > since) {
              replayedCount += 1;
              if (replayedCount > 0) {
                setCaughtUpBanner(`Synced ${replayedCount} missed ball${replayedCount === 1 ? '' : 's'} with zero gaps`);
                setTimeout(() => setCaughtUpBanner(null), 4000);
              }
            }

            lastSeqRef.current = incoming.seq;
            setScoreboard(sb);
            persistSnapshot(sb, incoming.seq);

            setBalls((prev) => {
              if (prev.some((b) => b.seq === incoming.seq)) return prev;
              return [incoming, ...prev].slice(0, 60);
            });

            // Bonus: Wicket browser push notification
            if (
              incoming.isWicket &&
              wicketAlertsRef.current &&
              'Notification' in window &&
              Notification.permission === 'granted'
            ) {
              new Notification(`WICKET! ${sb.battingTeam} ${sb.runs}/${sb.wickets}`, {
                body: `${incoming.batter} out (${incoming.wicketType || 'out'}) off ${incoming.bowler}`,
              });
            }
          }
          return;
        }

        if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
          return;
        }

        if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-60);
          });
          return;
        }

        if (msg.type === 'leaderboard') {
          setLeaderboard(msg.entries);
          return;
        }

        if (msg.type === 'innings_summary') {
          setSummaries((prev) => {
            const others = prev.filter((s) => s.innings !== msg.summary.innings);
            return [...others, msg.summary];
          });
        }
      } catch {
        // ignore malformed frame
      }
    };

    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      setConnStatus(navigator.onLine ? 'reconnecting' : 'offline');
      const attempt = Math.min(retryCountRef.current++, 6);
      const baseDelay = Math.min(1000 * 2 ** attempt, 12000);
      const jitter = Math.floor(Math.random() * 500);
      reconnectTimerRef.current = setTimeout(() => {
        connectWs();
      }, baseDelay + jitter);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [persistSnapshot]);

  useEffect(() => {
    // Load initial empty sequence so the UI always has the latest balls immediately on first visit
    lastSeqRef.current = 0;
    connectWs();
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        const current = wsRef.current;
        wsRef.current = null;
        current.close();
      }
    };
  }, [connectWs]);

  // Toggle wicket notifications
  async function handleToggleAlerts() {
    if (!('Notification' in window)) return;
    if (wicketAlerts) {
      setWicketAlerts(false);
      return;
    }
    const perm = await Notification.requestPermission();
    setWicketAlerts(perm === 'granted');
  }

  // Auth submit
  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
    const body =
      authMode === 'login'
        ? { email: authEmail, password: authPassword }
        : { email: authEmail, password: authPassword, name: authName };

    try {
      const res = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Authentication failed');
        return;
      }
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem('kb_token', data.token);
      localStorage.setItem('kb_user', JSON.stringify(data.user));
      setShowAuthModal(false);
      setAuthEmail('');
      setAuthPassword('');
      setAuthName('');
    } catch {
      setAuthError('Network error. Is the API running?');
    }
  }

  function handleLogout() {
    setToken(null);
    setUser(null);
    setMyPredictions([]);
    localStorage.removeItem('kb_token');
    localStorage.removeItem('kb_user');
  }

  // Prediction submit (predicts NEXT over = currentOver + 1)
  const targetOver = scoreboard ? scoreboard.currentOver + 1 : 2;
  const currentInnings = scoreboard?.innings ?? 1;
  const existingPredForNext = myPredictions.find(
    (p) => p.innings === currentInnings && p.over === targetOver
  );

  async function handlePredict(bucket: PredictionBucket) {
    if (!token) {
      setShowAuthModal(true);
      return;
    }
    setSubmittingPred(true);
    setPredStatus(null);
    try {
      const res = await fetch(`${API_URL}/api/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ innings: currentInnings, over: targetOver, bucket }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredStatus({ type: 'err', text: data.error || 'Could not submit prediction' });
        return;
      }
      setMyPredictions((prev) => [data.prediction, ...prev]);
      setPredStatus({ type: 'ok', text: `Locked in "${bucket}" for Over ${targetOver}!` });
    } catch {
      setPredStatus({ type: 'err', text: 'Network error submitting prediction.' });
    } finally {
      setSubmittingPred(false);
    }
  }

  // Chat submit
  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    if (!token) {
      setShowAuthModal(true);
      return;
    }
    const text = chatInput.trim();
    if (!text) return;
    setSendingChat(true);
    setChatFeedback(null);
    try {
      const res = await fetch(`${API_URL}/api/matches/${MATCH_ID}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatFeedback({
          type: 'err',
          text:
            res.status === 422
              ? `Blocked by AI moderation (422): ${data.error}`
              : res.status === 429
              ? `Slow down (429): ${data.error}`
              : data.error || 'Failed to send message',
        });
        return;
      }
      setChatInput('');
    } catch {
      setChatFeedback({ type: 'err', text: 'Network error sending message.' });
    } finally {
      setSendingChat(false);
    }
  }

  // Ask the Match submit
  async function handleAsk(questionText?: string) {
    if (!token) {
      setShowAuthModal(true);
      return;
    }
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    setAsking(true);
    setAskError(null);
    try {
      const res = await fetch(`${API_URL}/api/matches/${MATCH_ID}/ask`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAskError(data.error || 'Could not answer right now.');
        return;
      }
      setAskHistory((prev) => [{ q, a: data.answer, grounded: Boolean(data.grounded) }, ...prev]);
      setAskInput('');
    } catch {
      setAskError('Network error contacting match AI.');
    } finally {
      setAsking(false);
    }
  }

  // Bonus: Voice "Ask the Match" (Web Speech API)
  function handleVoiceAsk() {
    const SpeechRec =
      (window as unknown as Record<string, new () => { lang: string; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null }>).SpeechRecognition ||
      (window as unknown as Record<string, new () => { lang: string; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null }>).webkitSpeechRecognition;

    if (!SpeechRec) {
      setAskError('Voice input is not supported in this browser.');
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    setListening(true);
    setAskError(null);
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript || '';
      if (transcript) {
        setAskInput(transcript);
        void handleAsk(transcript);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => {
      setListening(false);
      setAskError('Could not capture voice. Please try typing your question.');
    };
    rec.start();
  }

  // Admin: simulate a delivery on demand
  async function handleAdminSimulate(payload?: { runs?: number; isWicket?: boolean }) {
    if (!token || user?.role !== 'admin') return;
    await fetch(`${API_URL}/api/matches/${MATCH_ID}/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload || {}),
    });
  }

  const statusPill = {
    live: { text: 'Live • <1s', cls: 'bg-emerald-500/20 text-emerald-100 border-emerald-400/40', dot: 'bg-emerald-400 live-dot' },
    connecting: { text: 'Connecting…', cls: 'bg-amber-500/20 text-amber-100 border-amber-400/40', dot: 'bg-amber-400 live-dot' },
    reconnecting: { text: 'Reconnecting…', cls: 'bg-amber-500/20 text-amber-100 border-amber-400/40', dot: 'bg-amber-400 live-dot' },
    offline: { text: 'Offline Cache', cls: 'bg-rose-500/20 text-rose-100 border-rose-400/40', dot: 'bg-rose-400' },
  }[connStatus];

  const renderPredictionsPanel = () => (
    <div className="space-y-4">
      <section className="rounded-2xl bg-white p-4 shadow-sm border border-emerald-900/10" aria-label="Next Over Prediction">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
              <Zap className="w-4 h-4 text-amber-500" />
              Next Over Prediction
            </h2>
            <p className="text-xs text-slate-500">
              Innings {currentInnings} • Over {targetOver} • Locks when Over {targetOver} starts
            </p>
          </div>
          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
            +10 exact • +3 adj
          </span>
        </div>

        {existingPredForNext ? (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-sm text-emerald-900 font-medium">
            Locked in: <span className="font-bold">{existingPredForNext.bucket} runs</span> for Over {targetOver}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {(['0-5', '6-10', '11+'] as PredictionBucket[]).map((bucket) => (
              <button
                key={bucket}
                disabled={submittingPred}
                onClick={() => handlePredict(bucket)}
                className="rounded-xl border-2 border-emerald-700/20 bg-emerald-50/50 hover:bg-emerald-700 hover:text-white hover:border-emerald-700 text-emerald-950 font-bold py-3 px-2 text-sm transition focus:outline-none focus:ring-2 focus:ring-amber-400 cursor-pointer disabled:opacity-50"
              >
                {bucket}
                <span className="block text-[10px] font-medium opacity-75">runs</span>
              </button>
            ))}
          </div>
        )}

        {predStatus && (
          <p
            className={`mt-2.5 text-xs font-medium ${
              predStatus.type === 'ok' ? 'text-emerald-700' : 'text-rose-600'
            }`}
            role="status"
          >
            {predStatus.text}
          </p>
        )}
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm border border-emerald-900/10" aria-label="Live Leaderboard">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5 mb-3">
          <Trophy className="w-4 h-4 text-amber-500" />
          Live Leaderboard
        </h2>
        {leaderboard.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">
            No scored predictions yet. Predict Over {targetOver} to claim #1!
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {leaderboard.map((entry) => {
              const isMe = user?.id === entry.userId;
              return (
                <li
                  key={entry.userId}
                  className={`flex items-center justify-between py-2.5 px-2 rounded-lg text-sm ${
                    isMe ? 'bg-amber-50 font-semibold' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-full bg-emerald-900 text-white text-xs font-bold flex items-center justify-center">
                      {entry.rank}
                    </span>
                    <span className="text-slate-900">
                      {entry.userName} {isMe && <span className="text-xs text-amber-700">(You)</span>}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="font-bold text-emerald-800">{entry.points} pts</span>
                    <span className="block text-[10px] text-slate-500">{entry.exactHits} exact</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );

  const renderChatPanel = () => (
    <section className="flex flex-col rounded-2xl bg-white shadow-sm border border-emerald-900/10 h-[430px]" aria-label="Fan Chat">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
        <span className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
          <MessageSquare className="w-4 h-4 text-emerald-700" />
          Fan Chat
        </span>
        <span className="text-[10px] font-medium text-slate-500">5 msgs / 10s • AI moderated</span>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {chatMessages.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-8">Start the roar! No messages yet.</p>
        ) : (
          chatMessages.map((m) => (
            <div key={m.id} className="rounded-xl bg-slate-50 px-3 py-2 text-sm">
              <span className="font-bold text-emerald-800 text-xs mr-1.5">{m.userName}</span>
              <span className="text-slate-800">{m.text}</span>
            </div>
          ))
        )}
      </div>

      {chatFeedback && (
        <div
          className={`mx-3 mb-2 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
            chatFeedback.type === 'err' ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-emerald-50 text-emerald-800'
          }`}
          role="alert"
        >
          {chatFeedback.text}
        </div>
      )}

      <form onSubmit={handleSendChat} className="p-3 border-t border-slate-100 flex gap-2">
        <input
          value={chatInput}
          onChange={(e) => setChatInput(e.target.value)}
          placeholder={token ? 'Cheer for your team…' : 'Sign in to chat…'}
          className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
          aria-label="Chat message"
        />
        <button
          type="submit"
          disabled={sendingChat}
          className="rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white px-3.5 py-2 flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-amber-400 cursor-pointer disabled:opacity-50"
          aria-label="Send chat message"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </section>
  );

  const renderAskPanel = () => (
    <section className="flex flex-col rounded-2xl bg-white shadow-sm border border-emerald-900/10 h-[430px]" aria-label="Ask the Match AI">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
        <span className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-amber-500" />
          Ask the Match
        </span>
        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1">
          <ShieldCheck className="w-3 h-3" />
          Grounded in match data
        </span>
      </div>

      <div className="px-3 pt-2.5 flex flex-wrap gap-1.5">
        {['Who is the top scorer?', 'Current run rate?', 'How many extras?', 'Top wicket taker?'].map((chip) => (
          <button
            key={chip}
            onClick={() => void handleAsk(chip)}
            className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-slate-100 hover:bg-emerald-100 hover:text-emerald-900 text-slate-700 transition cursor-pointer"
          >
            {chip}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {askError && (
          <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700" role="alert">
            {askError}
          </div>
        )}
        {askHistory.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-6">
            Ask anything about the stored match stats. Out-of-scope questions are safely refused.
          </p>
        ) : (
          askHistory.map((item, idx) => (
            <div key={idx} className="space-y-1">
              <p className="text-xs font-bold text-slate-700">Q: {item.q}</p>
              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-3 py-2 text-sm text-slate-900">
                {item.a}
              </div>
            </div>
          ))
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleAsk();
        }}
        className="p-3 border-t border-slate-100 flex gap-2"
      >
        <input
          value={askInput}
          onChange={(e) => setAskInput(e.target.value)}
          placeholder="Ask about scores, batters, wickets…"
          className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
          aria-label="Ask the match question"
        />
        <button
          type="button"
          onClick={handleVoiceAsk}
          className={`rounded-xl px-2.5 py-2 border transition cursor-pointer ${
            listening
              ? 'bg-rose-600 text-white border-rose-600'
              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
          aria-label="Voice Ask the Match"
          title="Voice input"
        >
          {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>
        <button
          type="submit"
          disabled={asking}
          className="rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-3.5 py-2 text-sm cursor-pointer disabled:opacity-50"
        >
          Ask
        </button>
      </form>
    </section>
  );

  const renderLiveFeed = () => {
    const latestBall = balls[0] ?? null;
    const currentOverBalls = latestBall
      ? balls.filter((b) => b.innings === latestBall.innings && b.over === latestBall.over)
      : [];
    const displayedBalls = showAllBalls ? balls : currentOverBalls;
    const hiddenCount = Math.max(0, balls.length - currentOverBalls.length);

    return (
    <div className="space-y-3">
      {summaries.map((s) => (
        <section
          key={s.innings}
          className="rounded-2xl bg-amber-50 border border-amber-200 p-4 shadow-sm"
          aria-label={`Innings ${s.innings} AI Summary`}
        >
          <h3 className="text-sm font-bold text-amber-950 flex items-center gap-1.5 mb-2">
            <Flame className="w-4 h-4 text-amber-600" />
            Innings {s.innings} Summary — {s.battingTeam}
          </h3>
          <ul className="space-y-1.5 text-xs text-amber-900 list-disc pl-4">
            {s.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </section>
      ))}

      <section className="rounded-2xl bg-white p-4 shadow-sm border border-emerald-900/10" aria-label="Ball by Ball Commentary">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
            <Radio className="w-4 h-4 text-emerald-700" />
            Ball-by-Ball Feed
          </h2>
          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
            {showAllBalls
              ? `All • ${balls.length} balls`
              : latestBall
              ? `Over ${latestBall.over} • ${currentOverBalls.length} ball${currentOverBalls.length === 1 ? '' : 's'}`
              : 'Live'}
          </span>
        </div>

        {loading ? (
          <div className="space-y-3" aria-busy="true">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-14 rounded-xl bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : displayedBalls.length === 0 ? (
          <p className="text-sm text-slate-500 text-center py-10">Waiting for the first delivery…</p>
        ) : (
          <>
            <ul className={`divide-y divide-slate-100 ${showAllBalls ? 'max-h-[480px] overflow-y-auto pr-1' : ''}`}>
              {displayedBalls.map((ball) => (
                <li key={ball.seq} className="py-3 flex items-start gap-3">
                  <div className="flex flex-col items-center min-w-[46px]">
                    <span
                      className={`w-9 h-9 rounded-full flex items-center justify-center text-xs shadow-sm ${ballBadgeClass(ball)}`}
                    >
                      {ballShortLabel(ball)}
                    </span>
                    <span className="text-[10px] font-semibold text-slate-400 mt-1">
                      {ball.over - 1}.{ball.ballInOver}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {ball.bowler} to {ball.batter}
                      </p>
                      <span className="text-[10px] text-slate-400 font-mono">#{ball.seq}</span>
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      {ball.commentary || 'Generating AI commentary…'}
                    </p>
                  </div>
                </li>
              ))}
            </ul>

            {(hiddenCount > 0 || showAllBalls) && (
              <div className="pt-3 mt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAllBalls((prev) => !prev)}
                  className="w-full py-2 px-3 rounded-xl text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-400"
                  aria-expanded={showAllBalls}
                >
                  {showAllBalls
                    ? 'Show current over only'
                    : `Show previous overs & all balls (${balls.length})`}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col pb-20 lg:pb-8">
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 bg-[#062c22] text-white shadow-md">
        <div className="max-w-7xl mx-auto px-4 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-500 text-slate-950 font-black flex items-center justify-center text-sm">
              K
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight leading-none">
                Krikbuzz Live
              </h1>
              <p className="text-[11px] text-emerald-200 truncate">{match?.title || 'IND vs AUS • Demo Match'}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className={`hidden sm:inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border ${statusPill.cls}`}>
              <span className={`w-2 h-2 rounded-full ${statusPill.dot}`} />
              {statusPill.text}
            </span>

            {user?.role === 'admin' && (
              <button
                onClick={() => void handleAdminSimulate()}
                className="hidden md:inline-flex items-center gap-1 text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 px-2.5 py-1.5 rounded-lg cursor-pointer"
                title="Admin: Simulate next ball"
              >
                <Play className="w-3 h-3" />
                Simulate Ball
              </button>
            )}

            <button
              onClick={() => void handleToggleAlerts()}
              className={`p-1.5 rounded-lg border transition cursor-pointer ${
                wicketAlerts
                  ? 'bg-emerald-600 border-emerald-400 text-white'
                  : 'bg-white/10 border-white/20 text-emerald-100 hover:bg-white/20'
              }`}
              title={wicketAlerts ? 'Wicket alerts ON' : 'Enable wicket alerts'}
              aria-label="Toggle wicket push notifications"
            >
              {wicketAlerts ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
            </button>

            {user ? (
              <button
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 text-xs font-semibold bg-white/10 hover:bg-white/20 border border-white/20 px-2.5 py-1.5 rounded-lg cursor-pointer"
              >
                <span className="hidden sm:inline">{user.name}</span>
                <LogOut className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                onClick={() => setShowAuthModal(true)}
                className="inline-flex items-center gap-1 text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-1.5 rounded-lg cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Reconnect / Error Banners */}
      {caughtUpBanner && (
        <div className="bg-emerald-600 text-white text-xs font-semibold text-center py-1.5 px-4" role="status">
          {caughtUpBanner}
        </div>
      )}
      {errorMsg && (
        <div className="bg-rose-600 text-white text-xs font-semibold text-center py-1.5 px-4 flex items-center justify-center gap-1.5" role="alert">
          <WifiOff className="w-3.5 h-3.5" />
          {errorMsg}
        </div>
      )}

      {/* Main Content */}
      <main className="max-w-7xl w-full mx-auto px-4 pt-4 space-y-4">
        {/* Sticky Live Scoreboard */}
        <section
          className="scoreboard-gradient rounded-2xl text-white p-4 sm:p-5 shadow-lg"
          aria-live="polite"
          aria-label="Live Scoreboard"
        >
          {scoreboard ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                      {scoreboard.battingTeam} Batting • Inn {scoreboard.innings}
                    </span>
                    <span className={`sm:hidden inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${statusPill.cls}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${statusPill.dot}`} />
                      {statusPill.text}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-2.5 mt-1">
                    <span className="text-4xl sm:text-5xl font-black tracking-tight">
                      {scoreboard.runs}/{scoreboard.wickets}
                    </span>
                    <span className="text-lg font-semibold text-emerald-200">
                      ({scoreboard.overs} ov)
                    </span>
                  </div>
                </div>

                <div className="text-right">
                  <div className="text-xs text-emerald-200">Current Run Rate</div>
                  <div className="text-2xl font-extrabold text-amber-300">
                    {scoreboard.runRate.toFixed(2)}
                  </div>
                  {scoreboard.targetRuns && (
                    <div className="text-xs font-medium text-emerald-100">
                      Target: {scoreboard.targetRuns}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-white/15 text-xs">
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {scoreboard.activeBatters.map((b) => (
                    <span key={b.name} className="text-emerald-50">
                      <strong className="text-white">{b.name}*</strong> {b.runs} ({b.balls})
                    </span>
                  ))}
                </div>
                <div className="sm:text-right text-emerald-100">
                  {scoreboard.currentBowler && (
                    <span>
                      <strong className="text-white">{scoreboard.currentBowler.name}</strong>{' '}
                      {scoreboard.currentBowler.wickets}-{scoreboard.currentBowler.runsConceded} ({scoreboard.currentBowler.overs})
                    </span>
                  )}
                </div>
              </div>

              {scoreboard.recentBalls.length > 0 && (
                <div className="flex items-center gap-1.5 pt-1 overflow-x-auto">
                  <span className="text-[10px] uppercase font-bold text-emerald-200 mr-1">Recent</span>
                  {scoreboard.recentBalls.map((rb) => (
                    <span
                      key={rb.seq}
                      className={`min-w-[26px] h-6 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                        rb.isWicket
                          ? 'bg-rose-500 text-white'
                          : rb.isBoundary
                          ? 'bg-amber-400 text-slate-950'
                          : 'bg-white/15 text-white'
                      }`}
                    >
                      {rb.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="h-24 animate-pulse rounded-xl bg-white/10" />
          )}
        </section>

        {/* Desktop 3-column layout */}
        <div className="hidden lg:grid lg:grid-cols-12 gap-4 items-start">
          <div className="col-span-5">{renderLiveFeed()}</div>
          <div className="col-span-3">{renderPredictionsPanel()}</div>
          <div className="col-span-4 space-y-3">
            <div className="grid grid-cols-2 gap-1 bg-white p-1 rounded-xl border border-emerald-900/10 shadow-sm">
              <button
                onClick={() => setDesktopSideTab('chat')}
                className={`py-2 text-xs font-bold rounded-lg transition cursor-pointer ${
                  desktopSideTab === 'chat' ? 'bg-emerald-800 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Fan Chat
              </button>
              <button
                onClick={() => setDesktopSideTab('ask')}
                className={`py-2 text-xs font-bold rounded-lg transition cursor-pointer ${
                  desktopSideTab === 'ask' ? 'bg-emerald-800 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Ask the Match
              </button>
            </div>
            {desktopSideTab === 'chat' ? renderChatPanel() : renderAskPanel()}
          </div>
        </div>

        {/* Mobile active tab view */}
        <div className="lg:hidden">
          {activeTab === 'live' && renderLiveFeed()}
          {activeTab === 'predict' && renderPredictionsPanel()}
          {activeTab === 'chat' && renderChatPanel()}
          {activeTab === 'ask' && renderAskPanel()}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 grid grid-cols-4 py-1.5 px-2 shadow-[0_-4px_12px_rgba(0,0,0,0.06)]"
        aria-label="Primary navigation"
      >
        {(
          [
            { id: 'live', label: 'Live', icon: Radio },
            { id: 'predict', label: 'Predict', icon: Trophy },
            { id: 'chat', label: 'Chat', icon: MessageSquare },
            { id: 'ask', label: 'Ask AI', icon: Sparkles },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center py-1 rounded-xl text-[11px] font-bold transition cursor-pointer ${
                active ? 'text-emerald-800 bg-emerald-50' : 'text-slate-500'
              }`}
              aria-current={active ? 'page' : undefined}
            >
              <Icon className="w-4 h-4 mb-0.5" />
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Sign In / Sign Up Modal */}
      {showAuthModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-slate-100">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-extrabold text-slate-900">
                {authMode === 'login' ? 'Sign In to Krikbuzz' : 'Create Fan Account'}
              </h2>
              <button
                onClick={() => setShowAuthModal(false)}
                className="text-slate-400 hover:text-slate-700 text-sm font-bold cursor-pointer"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === 'signup' && (
                <input
                  required
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="Your name"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              )}
              <input
                required
                type="email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="Email"
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              <input
                required
                type="password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="Password"
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              {authError && (
                <p className="text-xs font-medium text-rose-600" role="alert">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                className="w-full rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold py-2.5 text-sm cursor-pointer"
              >
                {authMode === 'login' ? 'Sign In' : 'Sign Up'}
              </button>
            </form>

            <div className="mt-3 text-center text-xs text-slate-600">
              {authMode === 'login' ? (
                <>
                  New here?{' '}
                  <button
                    onClick={() => {
                      setAuthMode('signup');
                      setAuthError(null);
                    }}
                    className="font-bold text-emerald-800 underline cursor-pointer"
                  >
                    Sign up
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <button
                    onClick={() => {
                      setAuthMode('login');
                      setAuthError(null);
                    }}
                    className="font-bold text-emerald-800 underline cursor-pointer"
                  >
                    Sign in
                  </button>
                </>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500">
              Demo fan: <code>rohit@krikbuzz.live</code> / <code>fan12345</code>
              <br />
              Demo admin: <code>admin@krikbuzz.live</code> / <code>admin123</code>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
