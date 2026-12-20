import React from 'react';
import { createRoot } from 'react-dom/client';
import PaperCrumple from './PaperCrumple.jsx';

/**
 * Mounts an interactive React Bits <PaperCrumple /> crumpled note sitting
 * on the right corner of the boy's study desk, and drives the boy's
 * writing / raise-hand-throw animation states.
 */
function DeskPaperBall() {
  return (
    <div className="rd-balls-stage" aria-label="Interactive crumpled note on desk">
      <div className="rd-ball-slot">
        <PaperCrumple
          src="enquiry-paper.webp"
          alt="Crumpled desk note"
          width={76}
          height={92}
          sceneHeight={78}
          initialCrumple={0.86}
          releaseBehavior="stay"
          crumpleAmount={0.92}
          crumpleDuration={0.42}
          releaseDuration={0.38}
          foldCount={7}
          foldSharpness={0.68}
          wrinkleDepth={0.82}
          creaseStrength={0.32}
          paperColor="#efe2c6"
          paperTexture={0.14}
          lightIntensity={1.9}
          lightAngle={-32}
          shadow
          shadowOpacity={0.16}
          draggable
          dragRotation={14}
          dragRadius={90}
          returnToOrigin={false}
          rotation={12}
          seed={19}
          detail={36}
        />
      </div>
    </div>
  );
}

let mounted = null;
window.FeeFitMountBinBalls = function () {
  const el = document.getElementById('rd-bin-balls');
  if (!el || mounted) return;
  mounted = createRoot(el);
  mounted.render(<DeskPaperBall />);
};
let throwTimer = 0;
window.FeeFitPulseBin = function () {
  const scene = document.getElementById('rd-boy-scene');
  if (!scene) return;
  clearTimeout(throwTimer);
  scene.classList.remove('is-writing', 'is-throwing');
  void scene.offsetWidth;
  scene.classList.add('is-throwing');
  const cap = document.getElementById('rd-scene-caption');
  if (cap) cap.textContent = 'Found one! Tossing note…';
  throwTimer = setTimeout(() => {
    scene.classList.remove('is-throwing');
    if (window.__rdSearching) {
      scene.classList.add('is-writing');
      if (cap) cap.textContent = 'Writing next note…';
    } else if (cap) {
      cap.textContent = 'All notes done!';
    }
  }, 660);
};
window.FeeFitSetBoyWriting = function (active) {
  window.__rdSearching = !!active;
  const scene = document.getElementById('rd-boy-scene');
  const cap = document.getElementById('rd-scene-caption');
  if (!scene) return;
  if (!scene.classList.contains('is-throwing')) {
    scene.classList.toggle('is-writing', !!active);
  }
  if (cap && !scene.classList.contains('is-throwing')) {
    cap.textContent = active ? 'Writing notes…' : 'All notes done!';
  }
};
