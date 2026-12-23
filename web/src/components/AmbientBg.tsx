export function AmbientBg() {
  return (
    <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden" aria-hidden="true">
      <div className="dot-matrix absolute inset-0 opacity-75" />
      <div
        className="orb-a absolute -left-32 -top-28 h-[460px] w-[460px] rounded-full opacity-25 blur-3xl"
        style={{ background: 'radial-gradient(circle, var(--primary), transparent 68%)' }}
      />
      <div
        className="orb-b absolute -right-28 top-10 h-[420px] w-[420px] rounded-full opacity-20 blur-3xl"
        style={{ background: 'radial-gradient(circle, var(--c2), transparent 70%)' }}
      />
      <div
        className="orb-c absolute bottom-[-160px] left-[32%] h-[440px] w-[440px] rounded-full opacity-15 blur-3xl"
        style={{ background: 'radial-gradient(circle, var(--c4), transparent 70%)' }}
      />
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 h-full w-full opacity-[0.28]"
      >
        <defs>
          <filter id="bgGlow" x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <path d="M -80 180 C 260 60, 520 380, 900 220 C 1180 100, 1340 240, 1520 150" fill="none" stroke="var(--primary)" strokeWidth="1.2" strokeOpacity="0.32" />
        <path d="M -80 180 C 260 60, 520 380, 900 220 C 1180 100, 1340 240, 1520 150" fill="none" stroke="var(--primary)" strokeWidth="1.4" className="wire-flow-bg" />
        <path d="M -60 560 C 310 700, 620 400, 1020 580 C 1220 670, 1380 510, 1520 610" fill="none" stroke="var(--c2)" strokeWidth="1.1" strokeOpacity="0.28" />
        <path d="M -60 560 C 310 700, 620 400, 1020 580 C 1220 670, 1380 510, 1520 610" fill="none" stroke="var(--c2)" strokeWidth="1.3" className="wire-flow-bg" />
        <path d="M -100 790 C 220 620, 660 880, 1120 710 C 1300 640, 1420 720, 1540 690" fill="none" stroke="var(--c4)" strokeWidth="1" strokeOpacity="0.22" />
        <path d="M -100 790 C 220 620, 660 880, 1120 710 C 1300 640, 1420 720, 1540 690" fill="none" stroke="var(--c4)" strokeWidth="1.2" className="wire-flow-bg" />
        <circle r="4" fill="var(--primary)" filter="url(#bgGlow)">
          <animateMotion dur="13s" repeatCount="indefinite" path="M -80 180 C 260 60, 520 380, 900 220 C 1180 100, 1340 240, 1520 150" />
        </circle>
        <circle r="3.5" fill="var(--primary)" filter="url(#bgGlow)" opacity="0.7">
          <animateMotion dur="13s" begin="-6.5s" repeatCount="indefinite" path="M -80 180 C 260 60, 520 380, 900 220 C 1180 100, 1340 240, 1520 150" />
        </circle>
        <circle r="4" fill="var(--c2)" filter="url(#bgGlow)">
          <animateMotion dur="16s" begin="-2s" repeatCount="indefinite" path="M -60 560 C 310 700, 620 400, 1020 580 C 1220 670, 1380 510, 1520 610" />
        </circle>
        <circle r="3.5" fill="var(--c4)" filter="url(#bgGlow)">
          <animateMotion dur="19s" begin="-9s" repeatCount="indefinite" path="M -100 790 C 220 620, 660 880, 1120 710 C 1300 640, 1420 720, 1540 690" />
        </circle>
      </svg>
    </div>
  );
}
