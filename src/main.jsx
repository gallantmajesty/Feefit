import { Component } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import FadeContent from './FadeContent.jsx';
import DitherVeil from './DitherVeil.jsx';
import FluxLines from './FluxLines.jsx';

// Plain opacity fade on scroll. (Was effect:'mist' = SVG turbulence mask + blur(10px)
// over each whole section — that blur is what made scrolling hang.)
const fadeProps = {
  effect: 'fade',
  blur: false,
  duration: 1.2,
  ease: 'power2.out',
  stagger: 0.1,
  threshold: 0.1
};

function wrapFade(selector, extra) {
  const el = document.querySelector(selector);
  if (!el) return;
  const frag = document.createDocumentFragment();
  while (el.firstChild) frag.appendChild(el.firstChild);
  let root;
  try {
    root = createRoot(el);
    flushSync(() => {
      root.render(
        <FadeContent className="fc-inner" {...fadeProps} {...extra} />
      );
    });
    const w = el.querySelector('.fc-inner');
    if (w) w.appendChild(frag);
  } catch (err) {
    console.error('FadeContent wrap failed for', selector, err);
    el.appendChild(frag);
    try { root && root.unmount(); } catch (e) { /* ignore */ }
  }
}

// FluxLines over the paper background: brown ink lines only (lightMode = ink on light paper).
// Listens on window, so the pointer-events:none layer never blocks clicks.
class FluxBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err) {
    console.error('FluxLines failed, paper background only', err);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const fluxEl = document.getElementById('flux-bg');
if (fluxEl) {
  createRoot(fluxEl).render(
    <FluxBoundary>
      <FluxLines
        colors={['#5a3418', '#7c4a21', '#96622f', '#a97a45']}
        glow={1.6}
        rimWidth={0.18}
        lineWidth={1}
        flowDirection="down"
        mouseInteraction
        clickSwirl
        sharpness={6}
        lightMode
        transparent
        speed={0.4}
        scale={1.1}
        shimmer={1.1}
        opacity={0.6}
        dpr={0.75}
      />
    </FluxBoundary>
  );
}

const sections = [
  '.hero',
  '#ticket',
  '#how',
  '#data',
  '#studio',
  '#faq',
  '.last',
  'footer.wrap'
];

sections.forEach((sel) => wrapFade(sel));

// DitherVeil behind the hero title; static collage if WebGL/React fails.
class VeilBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err) {
    console.error('DitherVeil failed, using static image', err);
  }
  render() {
    if (this.state.failed) {
      return <img className="thumb-fallback" src="hero-collage.webp" alt="" />;
    }
    return this.props.children;
  }
}

const veilEl = document.getElementById('hero-veil');
if (veilEl) {
  createRoot(veilEl).render(
    <VeilBoundary>
      <DitherVeil
        src="hero-collage.webp"
        fit="contain"
        pattern="floyd"
        palette="duotone"
        pixelSize={2}
        levels={2}
        inkColor="#5b3a22"
        paperColor="#f6f2e9"
        contrast={1.15}
        brightness={0}
        revealRadius={200}
        softness={0.6}
        linger={1}
        rimColor="#8b5a2b"
        rim={0.3}
        reverse={false}
        wander={false}
        clickBurst
        className="hero-veil-canvas"
      />
    </VeilBoundary>
  );
}
