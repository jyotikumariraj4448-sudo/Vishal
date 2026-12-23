import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Settings, X, User, Save, Bell, Volume2, Sparkles } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { doc, updateDoc } from 'firebase/firestore';

interface Props {
  userId: string;
  currentName: string;
  onClose: () => void;
  onUpdateName: (newName: string) => void;
}

export default function SettingsModal({ userId, currentName, onClose, onUpdateName }: Props) {
  const [name, setName] = useState(currentName);
  const [isSaving, setIsSaving] = useState(false);

  const handleSave = async () => {
    const cleanName = name.trim().slice(0, 100);
    if (!cleanName) return;
    setIsSaving(true);
    try {
      const userRef = doc(db, "users", userId);
      await updateDoc(userRef, {
        displayName: cleanName
      });
      onUpdateName(cleanName);
      onClose();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${userId}`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-xl p-4">
      <motion.div 
        initial={{ opacity: 0, scale: 0.9, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="w-full max-w-lg bg-[#0a0a0a] border border-white/10 rounded-[2.5rem] overflow-hidden shadow-2xl"
      >
        <div className="p-8">
          <div className="flex justify-between items-center mb-8">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-violet-500/20 flex items-center justify-center">
                <Settings size={20} className="text-violet-400" />
              </div>
              <h2 className="text-2xl font-serif font-medium text-white">Settings</h2>
            </div>
            <button 
              onClick={onClose}
              className="p-2 rounded-full hover:bg-white/10 text-white/40 transition-colors"
            >
              <X size={24} />
            </button>
          </div>

          <div className="space-y-6">
            {/* Identity Group */}
            <div className="space-y-4">
              <label className="text-xs font-mono uppercase tracking-[0.2em] text-white/40 block ml-1">Identity</label>
              <div className="bg-white/5 border border-white/10 rounded-2xl p-4 flex items-center gap-4">
                <div className="w-12 h-12 rounded-full bg-gradient-to-tr from-violet-500/20 to-pink-500/20 flex items-center justify-center">
                  <User size={24} className="text-white/60" />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-white/40 mb-1">Display Name</p>
                  <input 
                    type="text" 
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full bg-transparent border-none outline-none text-white font-medium p-0"
                    placeholder="Enter your name..."
                  />
                </div>
              </div>
            </div>

            {/* Mobile Settings Group */}
            <div className="space-y-4">
              <label className="text-xs font-mono uppercase tracking-[0.2em] text-white/40 block ml-1">Zoya Control Center</label>
              <div className="grid grid-cols-1 gap-3">
                <div className="bg-white/5 border border-white/10 rounded-2xl p-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Sparkles size={20} className="text-violet-400" />
                    <div>
                      <p className="text-sm text-white font-medium">Sass Mode</p>
                      <p className="text-[10px] text-white/40">Zoya will roast you more often</p>
                    </div>
                  </div>
                  <div className="w-12 h-6 bg-violet-500/50 rounded-full flex items-center px-1 relative cursor-pointer">
                    <div className="w-4 h-4 bg-white rounded-full translate-x-6" />
                  </div>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-2xl p-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Volume2 size={20} className="text-cyan-400" />
                    <div>
                      <p className="text-sm text-white font-medium">Audio Feedback</p>
                      <p className="text-[10px] text-white/40">Speak responses automatically</p>
                    </div>
                  </div>
                  <div className="w-12 h-6 bg-cyan-500/50 rounded-full flex items-center px-1 relative cursor-pointer">
                    <div className="w-4 h-4 bg-white rounded-full translate-x-6" />
                  </div>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-2xl p-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Settings size={20} className="text-pink-400" />
                    <div>
                      <p className="text-sm text-white font-medium">Auto-Browser</p>
                      <p className="text-[10px] text-white/40">Allow Zoya to open YouTube & links</p>
                    </div>
                  </div>
                  <div className="w-12 h-6 bg-pink-500/50 rounded-full flex items-center px-1 relative cursor-pointer">
                    <div className="w-4 h-4 bg-white rounded-full translate-x-6" />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-10 flex gap-4">
            <button 
              onClick={handleSave}
              disabled={isSaving || !name.trim()}
              className="flex-1 py-4 bg-white text-black font-bold rounded-2xl hover:bg-gray-200 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Save size={18} />
              {isSaving ? "Saving..." : "Save Preferences"}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
