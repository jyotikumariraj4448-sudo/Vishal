import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Mic, MicOff, Loader2, Volume2, VolumeX, Keyboard, Send, Trash2, LogIn, LogOut, User as UserIcon, Settings as SettingsIcon, MessageSquare, Sparkles, X } from "lucide-react";
import { getZoyaResponse, getZoyaAudio, resetZoyaSession } from "./services/geminiService";
import { processCommand } from "./services/commandService";
import { LiveSessionManager } from "./services/liveService";
import Visualizer from "./components/Visualizer";
import PermissionModal from "./components/PermissionModal";
import SettingsModal from "./components/SettingsModal";
import { playAudio, stopAllAudio } from "./utils/audioUtils";
import { motion, AnimatePresence } from "motion/react";
import { auth, db, handleFirestoreError, OperationType } from "./lib/firebase";
import { 
  signInWithPopup, 
  GoogleAuthProvider, 
  onAuthStateChanged, 
  User as FirebaseUser,
  signOut
} from "firebase/auth";
import { 
  doc, 
  getDoc, 
  setDoc, 
  collection, 
  query, 
  where, 
  orderBy, 
  onSnapshot, 
  addDoc, 
  serverTimestamp,
  deleteDoc,
  getDocs,
  writeBatch,
  limit
} from "firebase/firestore";

type AppState = "idle" | "listening" | "processing" | "speaking";

interface ChatMessage {
  id: string;
  sender: "user" | "zoya";
  text: string;
}

declare global {
  interface Window {
    SpeechRecognition: any;
    webkitSpeechRecognition: any;
  }
}

export default function App() {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [userName, setUserName] = useState<string>("Boss");
  const [userLocation, setUserLocation] = useState<string>("Unknown");
  const [appState, setAppState] = useState<AppState>("idle");

  // Fetch location
  useEffect(() => {
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude } = position.coords;
          setUserLocation(`Latitude: ${latitude}, Longitude: ${longitude}`);
        },
        (error) => {
          console.warn("Geolocation error:", error.message);
        }
      );
    }
  }, []);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef(messages);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Auth state readiness listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  const uid = user?.uid ?? null;

  // Load or create user profile
  useEffect(() => {
    if (!authReady || !uid || !user) {
      setUserName("Boss");
      return;
    }

    let cancelled = false;
    const userRef = doc(db, "users", uid);

    (async () => {
      try {
        const userDocSnap = await getDoc(userRef);
        if (cancelled || auth.currentUser?.uid !== uid) return;

        if (userDocSnap.exists()) {
          const profileData = userDocSnap.data();
          if (profileData?.displayName) {
            setUserName(profileData.displayName);
          }
        } else {
          const rawName = user.displayName?.trim();
          const initialName = rawName && rawName.length > 0 ? rawName.slice(0, 100) : "Boss";
          try {
            await setDoc(userRef, {
              displayName: initialName,
              createdAt: serverTimestamp(),
            });
            if (!cancelled && auth.currentUser?.uid === uid) {
              setUserName(initialName);
            }
          } catch (createError) {
            if (!cancelled && auth.currentUser?.uid === uid) {
              handleFirestoreError(createError, OperationType.CREATE, `users/${uid}`);
            }
          }
        }
      } catch (error) {
        if (!cancelled && auth.currentUser?.uid === uid) {
          console.error("Error loading user profile", error);
          handleFirestoreError(error, OperationType.GET, `users/${uid}`);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, uid, user]);

  // Live chat history listener (properly cleaned up on sign-out / unmount)
  useEffect(() => {
    if (!authReady || !uid) {
      setMessages([]);
      return;
    }

    let cancelled = false;
    const messagesQuery = query(
      collection(db, "chat_history"),
      where("userId", "==", uid),
      orderBy("timestamp", "desc"),
      limit(50)
    );

    const unsubscribeMessages = onSnapshot(
      messagesQuery,
      (snapshot) => {
        if (cancelled) return;
        const history = snapshot.docs
          .map(
            (d) =>
              ({
                id: d.id,
                sender: d.data().sender,
                text: d.data().text,
              }) as ChatMessage
          )
          .reverse();
        setMessages(history);
      },
      (error) => {
        if (!cancelled && auth.currentUser?.uid === uid) {
          handleFirestoreError(error, OperationType.LIST, "chat_history");
        }
      }
    );

    return () => {
      cancelled = true;
      unsubscribeMessages();
    };
  }, [authReady, uid]);

  const saveMessage = useCallback(async (sender: "user" | "zoya", text: string) => {
    const activeUser = auth.currentUser;
    if (!activeUser) return;
    const cleanText = text.trim();
    if (!cleanText) return;
    const path = "chat_history";
    try {
      await addDoc(collection(db, path), {
        userId: activeUser.uid,
        sender,
        text: cleanText.slice(0, 10000),
        timestamp: serverTimestamp(),
      });
    } catch (error) {
      if (auth.currentUser?.uid === activeUser.uid) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    }
  }, []);

  const [isMuted, setIsMuted] = useState(false);

  useEffect(() => {
    if (liveSessionRef.current) {
      liveSessionRef.current.isMuted = isMuted;
    }
    if (isMuted) {
      stopAllAudio();
    }
  }, [isMuted]);

  const [showTextInput, setShowTextInput] = useState(false);
  const [textInput, setTextInput] = useState("");
  const [showPermissionModal, setShowPermissionModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isSessionActive, setIsSessionActive] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error("Login failed", error);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (liveSessionRef.current) {
      liveSessionRef.current.stop();
      liveSessionRef.current = null;
    }
    setIsSessionActive(false);
    setAppState("idle");
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed", error);
    }
  };

  const liveSessionRef = useRef<LiveSessionManager | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const generateExtraContext = useCallback(() => {
    const now = new Date();
    const timeStr = now.toLocaleString();
    const contextHeader = `Current Time: ${timeStr}\nUser Location: ${userLocation}\n\n`;
    
    const recentHistory = messagesRef.current.slice(-50);
    if (recentHistory.length === 0) return contextHeader;
    return contextHeader + "Recent Chat History:\n" + recentHistory.map(m => `${m.sender === 'zoya' ? 'Zoya' : userName}: ${m.text}`).join("\n");
  }, [userName, userLocation]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, appState]);

  const recentMessages = useMemo(() => {
    return messages.slice(-3).reverse();
  }, [messages]);

  const handleTextCommand = useCallback(async (finalTranscript: string) => {
    if (!finalTranscript.trim()) {
      setAppState("idle");
      return;
    }

    await saveMessage("user", finalTranscript);
    
    if (isSessionActive && liveSessionRef.current) {
      liveSessionRef.current.sendText(finalTranscript);
      return;
    }

    setAppState("processing");
    const commandResult = processCommand(finalTranscript);

    let responseText = "";

    if (commandResult.isBrowserAction) {
      responseText = commandResult.action;
      await saveMessage("zoya", responseText);

      if (!isMuted) {
        setAppState("speaking");
        const audioData = await getZoyaAudio(responseText);
        if (audioData) {
          await playAudio(audioData.audio, audioData.mimeType);
        }
      }

      setAppState("idle");

      setTimeout(() => {
        if (commandResult.url) {
          window.open(commandResult.url, "_blank");
        }
      }, 1500);
    } else {
      const extraContext = generateExtraContext();
      responseText = await getZoyaResponse(finalTranscript, messagesRef.current, userName, extraContext);
      await saveMessage("zoya", responseText);

      if (!isMuted) {
        setAppState("speaking");
        const audioData = await getZoyaAudio(responseText);
        if (audioData) {
          await playAudio(audioData.audio, audioData.mimeType);
        }
      }
      setAppState("idle");
    }
  }, [isMuted, isSessionActive, userName, generateExtraContext, saveMessage]);

  useEffect(() => {
    return () => {
      if (liveSessionRef.current) {
        liveSessionRef.current.stop();
      }
    };
  }, []);

  const toggleListening = async () => {
    if (isSessionActive) {
      setIsSessionActive(false);
      if (liveSessionRef.current) {
        liveSessionRef.current.stop();
        liveSessionRef.current = null;
      }
      setAppState("idle");
      resetZoyaSession();
    } else {
      try {
        setIsSessionActive(true);
        resetZoyaSession();

        const extraContext = generateExtraContext();
        const session = new LiveSessionManager(
          userName,
          extraContext,
          () => messagesRef.current
        );
        session.isMuted = isMuted;
        liveSessionRef.current = session;

        session.onStateChange = (state) => {
          setAppState(state);
        };

        session.onMessage = (sender, text) => {
          void saveMessage(sender, text);
        };

        session.onCommand = (url) => {
          setTimeout(() => {
            window.open(url, "_blank");
          }, 1000);
        };

        session.onPermissionError = () => {
          setShowPermissionModal(true);
          setIsSessionActive(false);
          setAppState("idle");
        };

        session.onStop = () => {
          liveSessionRef.current = null;
          setIsSessionActive(false);
          setAppState("idle");
        };

        await session.start();
      } catch (e) {
        console.error("Failed to start session", e);
        setShowPermissionModal(true);
        setIsSessionActive(false);
        setAppState("idle");
      }
    }
  };

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!textInput.trim()) return;
    handleTextCommand(textInput);
    setTextInput("");
    setShowTextInput(false);
  };

  return (
    <div className="h-[100dvh] w-screen bg-[#050505] text-white flex flex-col items-center justify-between font-sans relative overflow-hidden m-0 p-0">
      {showPermissionModal && <PermissionModal onClose={() => setShowPermissionModal(false)} />}
      
      {user && showSettingsModal && (
        <SettingsModal 
          userId={user.uid} 
          currentName={userName} 
          onClose={() => setShowSettingsModal(false)} 
          onUpdateName={(newName) => setUserName(newName)}
        />
      )}

      {/* Cinematic Background Gradients */}
      <div className="absolute inset-0 w-full h-full overflow-hidden pointer-events-none">
        <motion.div 
          animate={{ 
            scale: [1, 1.2, 1],
            opacity: [0.1, 0.2, 0.1]
          }}
          transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
          className="absolute top-[-20%] left-[-10%] w-[60%] h-[60%] bg-violet-600/20 blur-[120px] rounded-full" 
        />
        <motion.div 
          animate={{ 
            scale: [1.2, 1, 1.2],
            opacity: [0.1, 0.2, 0.1]
          }}
          transition={{ duration: 12, repeat: Infinity, ease: "easeInOut" }}
          className="absolute bottom-[-20%] right-[-10%] w-[60%] h-[60%] bg-pink-600/20 blur-[120px] rounded-full" 
        />
        <div className="absolute top-[40%] left-[20%] w-[30%] h-[30%] bg-cyan-600/5 blur-[100px] rounded-full" />
      </div>

      {/* Header */}
      <header className="absolute top-0 left-0 w-full flex justify-between items-center z-30 shrink-0 px-6 py-4 md:px-12 md:py-6">
        <div className="flex items-center gap-3">
          <motion.div 
            whileHover={{ scale: 1.1, rotate: 5 }}
            className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-violet-500 via-pink-500 to-orange-500 flex items-center justify-center font-bold text-lg shadow-lg shadow-pink-500/20"
          >
            Z
          </motion.div>
          <div>
            <h1 className="text-xl font-serif font-medium tracking-wide opacity-90 leading-none mb-1">Zoya</h1>
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
              <span className="text-[10px] uppercase tracking-widest text-white/40 font-mono">Neural Active</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <div className="flex items-center gap-1 p-1 pr-3 rounded-full bg-white/5 border border-white/10 backdrop-blur-md">
              <button 
                onClick={() => setShowSettingsModal(true)}
                className="p-1.5 rounded-full hover:bg-white/10 text-violet-400 transition-colors"
                title="Settings"
              >
                <UserIcon size={16} />
              </button>
              <span className="text-sm font-medium opacity-80 max-w-[100px] truncate">{userName}</span>
              <button 
                onClick={handleLogout}
                className="ml-2 p-1.5 rounded-full hover:bg-white/10 text-white/40 hover:text-white transition-colors"
                title="Logout"
              >
                <LogOut size={14} />
              </button>
            </div>
          )}
          <button
            onClick={() => setIsMuted(!isMuted)}
            className={`p-2.5 rounded-full transition-all border ${isMuted ? 'bg-red-500/10 border-red-500/30 text-red-400' : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10'}`}
            title={isMuted ? "Unmute" : "Mute"}
          >
            {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="absolute inset-0 flex flex-col items-center justify-center w-full h-full z-10 p-6 md:p-12 overflow-hidden">
        
        {/* Welcome Greeting */}
        <AnimatePresence>
          {!isSessionActive && appState === "idle" && user && (
            <motion.div 
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="absolute top-[20%] text-center z-20 pointer-events-none"
            >
              <h2 className="text-4xl md:text-6xl font-serif font-light tracking-tight text-white/90 mb-4">
                Namaste, <span className="text-transparent bg-clip-text bg-gradient-to-r from-violet-400 to-pink-400 font-medium">{userName}</span>
              </h2>
              <div className="flex items-center justify-center gap-2 text-white/30 font-serif italic text-lg">
                <Sparkles size={16} className="text-pink-400/50" />
                "Waiting for you to say something smart..."
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Visualizer Background */}
        <div className="absolute inset-0 flex items-center justify-center z-0 pointer-events-none opacity-60">
          <Visualizer state={appState} />
        </div>

        {/* Status Indicators */}
        <div className="w-full h-full flex items-center justify-between pointer-events-none z-10 max-w-7xl mx-auto">
          {/* Left: Zoya Status */}
          <div className="hidden md:flex flex-col gap-6 w-[20%]">
            <AnimatePresence>
              {appState === "processing" && (
                <motion.div
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="p-4 rounded-2xl bg-cyan-500/10 border border-cyan-500/20 backdrop-blur-md"
                >
                  <div className="flex items-center gap-3 text-cyan-400 mb-1">
                    <Loader2 size={16} className="animate-spin" />
                    <span className="text-xs font-mono uppercase tracking-widest">Neural Link</span>
                  </div>
                  <p className="text-sm text-white/70 italic font-serif">Zoya is overthinking her response...</p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Right: Recent Conversations */}
          <div className="hidden md:flex flex-col gap-4 w-[25%] items-end">
            <AnimatePresence>
              {!isSessionActive && recentMessages.length > 0 && (
                <motion.div 
                  initial={{ opacity: 0, x: 30 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="w-full flex flex-col gap-3 pointer-events-auto"
                >
                  <label className="text-[10px] font-mono uppercase tracking-[0.2em] text-white/30 text-right pr-2">Sub-conscious Stored</label>
                  {recentMessages.map((msg, i) => (
                    <motion.div 
                      key={msg.id}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1 - (i * 0.2), y: 0 }}
                      className={`p-3 rounded-2xl border backdrop-blur-sm text-xs leading-relaxed ${
                        msg.sender === 'zoya' 
                          ? 'bg-violet-500/5 border-violet-500/10 text-white/60 self-end text-right' 
                          : 'bg-white/5 border-white/10 text-white/40 self-start'
                      }`}
                    >
                      {msg.text.length > 100 ? msg.text.substring(0, 100) + "..." : msg.text}
                    </motion.div>
                  ))}
                  <button 
                    onClick={() => setShowTextInput(true)}
                    className="mt-2 flex items-center gap-2 text-[10px] text-pink-400/60 hover:text-pink-400 transition-colors self-end pr-2 uppercase tracking-widest font-mono"
                  >
                    View History <MessageSquare size={10} />
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Mobile Listening Hint */}
        <AnimatePresence>
          {appState === "listening" && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              className="absolute bottom-32 z-20 md:hidden bg-violet-500/20 border border-violet-500/30 px-6 py-2 rounded-full backdrop-blur-md flex items-center gap-2 text-violet-300 italic text-sm"
            >
              <div className="w-2 h-2 rounded-full bg-violet-400 animate-pulse" />
              Hurry up, I'm waiting...
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Footer Controls */}
      <footer className="absolute bottom-0 left-0 w-full flex flex-col items-center justify-center pb-8 md:pb-12 z-30 shrink-0 gap-6">
        
        {/* Quick Actions Placeholder */}
        {!isSessionActive && !showTextInput && (
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex flex-wrap gap-2 justify-center px-4"
          >
            {["Tell a joke", "How's your mood?", "Any tasks?"].map((chip) => (
              <button 
                key={chip}
                onClick={() => handleTextCommand(chip)}
                className="px-4 py-2 rounded-full bg-white/5 border border-white/10 text-[11px] font-medium text-white/50 hover:bg-white/10 hover:text-white transition-all uppercase tracking-wider"
              >
                {chip}
              </button>
            ))}
          </motion.div>
        )}

        <AnimatePresence>
          {showTextInput && (
            <motion.form 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              onSubmit={handleTextSubmit}
              className="w-[90%] max-w-xl flex items-center gap-2 bg-white/5 border border-white/10 rounded-[2rem] p-1.5 pl-6 backdrop-blur-xl shadow-2xl"
            >
              <input 
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Type your clever thoughts here..."
                className="flex-1 bg-transparent border-none outline-none text-white placeholder:text-white/20 text-sm py-4"
                autoFocus
              />
              <div className="flex gap-1 pr-1">
                <button 
                  type="button"
                  onClick={() => setShowTextInput(false)}
                  className="p-3 rounded-full hover:bg-white/5 text-white/30"
                >
                  <X className="w-5 h-5" />
                </button>
                <button 
                  type="submit"
                  disabled={!textInput.trim()}
                  className="p-4 rounded-full bg-gradient-to-tr from-violet-500 to-pink-500 hover:shadow-lg hover:shadow-pink-500/20 disabled:opacity-50 transition-all text-white"
                >
                  <Send size={18} />
                </button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>

        <div className="flex items-center gap-4">
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={toggleListening}
            className={`
              group relative flex items-center gap-3 px-10 py-5 rounded-[2rem] font-bold tracking-widest uppercase text-xs transition-all duration-500 shadow-2xl
              ${
                isSessionActive
                  ? "bg-red-500/10 text-red-500 border border-red-500/50 hover:bg-red-500/20 shadow-red-500/10"
                  : "bg-white text-black border border-white shadow-white/10"
              }
            `}
          >
            <div className={`absolute inset-0 rounded-[2rem] bg-current opacity-0 group-hover:opacity-10 transition-opacity blur-xl ${isSessionActive ? 'bg-red-500' : 'bg-white'}`} />
            {isSessionActive ? (
              <>
                <MicOff size={18} />
                <span>Disconnect Link</span>
              </>
            ) : (
              <>
                <Mic size={18} className="group-hover:rotate-12 transition-transform" />
                <span>Establish Voice Link</span>
              </>
            )}
          </motion.button>
          
          {!isSessionActive && (
            <button
              onClick={() => setShowTextInput(!showTextInput)}
              className="p-5 rounded-full bg-white/5 border border-white/10 hover:bg-white/10 hover:border-white/30 transition-all shadow-2xl group"
              title="Type instead"
            >
              <Keyboard size={20} className="text-white/60 group-hover:text-white transition-colors" />
            </button>
          )}
        </div>
      </footer>

      {/* Login Overlay */}
      <AnimatePresence>
        {!user && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-2xl"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="w-full max-w-sm p-10 rounded-[3rem] bg-white/5 border border-white/10 flex flex-col items-center text-center gap-8 shadow-3xl"
            >
              <div className="relative">
                <motion.div 
                  animate={{ rotate: 360 }}
                  transition={{ duration: 20, repeat: Infinity, ease: "linear" }}
                  className="absolute inset-[-10px] rounded-full border border-dashed border-white/20"
                />
                <div className="w-24 h-24 rounded-[2rem] bg-gradient-to-tr from-violet-600 to-pink-600 flex items-center justify-center text-4xl font-bold font-serif shadow-2xl shadow-pink-600/30">
                  Z
                </div>
              </div>
              <div>
                <h2 className="text-3xl font-serif font-semibold mb-3 tracking-tight">Meet Zoya</h2>
                <p className="text-white/50 text-sm leading-relaxed px-2">Your witty, sassy, and intelligent AI companion. Login to remember your preferences and chats.</p>
              </div>
              <button
                onClick={handleLogin}
                disabled={isLoggingIn}
                className="w-full flex items-center justify-center gap-3 py-4 rounded-2xl bg-white text-black font-bold hover:bg-gray-100 transition-all disabled:opacity-50 shadow-xl"
              >
                {isLoggingIn ? (
                  <Loader2 className="animate-spin text-black" size={20} />
                ) : (
                  <>
                    <LogIn size={20} />
                    <span>Login with Google</span>
                  </>
                )}
              </button>
              <div className="space-y-1">
                <p className="text-[10px] text-white/20 italic tracking-wider uppercase font-mono">
                  "Hurry up, I don't have all day!" 
                </p>
                <p className="text-[9px] text-pink-500/40 uppercase tracking-widest font-mono">— Zoya</p>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

