import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import FadeContent from './FadeContent.jsx';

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
