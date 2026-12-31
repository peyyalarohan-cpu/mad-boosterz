'use client';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';

export default function LandingPage() {
  const router = useRouter();
  const [code, setCode] = useState('');

  function join(e: FormEvent) {
    e.preventDefault();
    const clean = code.trim().toUpperCase().replace(/\s+/g, '');
    const normalized = clean.startsWith('MB-') ? clean : `MB-${clean}`;
    if (/^MB-[A-Z0-9]{4}$/.test(normalized)) router.push(`/join/${normalized}`);
  }

  return (
    <main className="landing-shell">
      <div className="ambient ambient-a" />
      <div className="ambient ambient-b" />
      <nav className="topbar container">
        <a className="brand" href="/" aria-label="Mad Booster home"><span className="brand-mark">M</span>MAD BOOSTER</a>
        <span className="beta-pill">BROWSER AUDIO</span>
      </nav>
      <section className="hero container">
        <div className="hero-copy">
          <div className="eyebrow">DISTRIBUTED AUDIO • NO APP INSTALL</div>
          <h1>Turn Every Device <span>Into One Speaker</span></h1>
          <p className="hero-sub">Play music on one device. Hear it everywhere. Mad Booster streams supported Host audio to phones, tablets and laptops using WebRTC.</p>
          <div className="hero-actions">
            <button className="button primary" onClick={() => router.push('/host')}>Start a Session</button>
            <a className="button secondary" href="#join">Join a Session</a>
          </div>
          <div className="truth-note"><span>●</span> Host audio capture depends on browser and operating-system support. Mad Booster never bypasses protected media restrictions.</div>
        </div>
        <div className="visual-card" aria-label="Synchronized audio visualization">
          <div className="visual-top"><span>LIVE DISTRIBUTION</span><span className="live-dot">● READY</span></div>
          <div className="waveform" aria-hidden="true">
            {[18,32,51,77,44,90,66,38,82,58,27,71,94,56,34,64,47,78,39,20].map((h, i) => <i key={i} style={{height:`${h}%`}} />)}
          </div>
          <div className="device-strip">
            <div><strong>01</strong><span>HOST</span></div><b>→</b><div><strong>50</strong><span>LISTENERS</span></div><b>→</b><div><strong>OPUS</strong><span>WEBRTC</span></div>
          </div>
        </div>
      </section>
      <section className="join-panel container" id="join">
        <div><div className="eyebrow">HAVE A ROOM CODE?</div><h2>Join the sound.</h2></div>
        <form onSubmit={join} className="join-form">
          <label htmlFor="room-code">Room code</label>
          <div className="join-row"><input id="room-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="MB-7264" autoCapitalize="characters" /><button className="button primary" type="submit">Join</button></div>
        </form>
      </section>
    </main>
  );
}
