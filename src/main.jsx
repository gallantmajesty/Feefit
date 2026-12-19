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

// DitherVeil hero image: static image fallback if WebGL/React fails.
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
      return <img className="student-fallback" src="student-collage.webp" alt="" />;
    }
    return this.props.children;
  }
}

const veilEl = document.getElementById('student-veil');
if (veilEl) {
  createRoot(veilEl).render(
    <VeilBoundary>
      <DitherVeil
        src="student-collage.webp"
        fit="contain"
        pattern="floyd"
        palette="duotone"
        pixelSize={2}
        levels={2}
        inkColor="#201e1a"
        paperColor="#ffffff"
        contrast={0.95}
        brightness={-0.04}
        revealRadius={200}
        softness={0.6}
        linger={1}
        rimColor="#bd3022"
        rim={0.35}
        reverse={false}
        wander
        clickBurst
        className="student-veil"
      />
    </VeilBoundary>
  );
}
