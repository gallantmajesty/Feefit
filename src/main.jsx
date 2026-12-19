import { Component } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import FadeContent from './FadeContent.jsx';
import DitherVeil from './DitherVeil.jsx';

const mistProps = {
  effect: 'mist',
  duration: 1.8,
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
        <FadeContent className="fc-inner" {...mistProps} {...extra} />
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
      return <img className="thumb-fallback" src="hero-collage.png" alt="" />;
    }
    return this.props.children;
  }
}

const veilEl = document.getElementById('hero-veil');
if (veilEl) {
  createRoot(veilEl).render(
    <VeilBoundary>
      <DitherVeil
        src="hero-collage.png"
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
