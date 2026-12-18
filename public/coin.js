// Each face is minted once per finish. Only transforms and the reflection move.
const metals = {
  copper: ['#30170e', '#76452d', '#bb805a', '#efb584', '#ffe4c7', '#fff7e7'],
  gold: ['#62400d', '#a26a15', '#dda536', '#ffd773', '#fff1b7', '#fffced'],
  silver: ['#323946', '#697583', '#a5b1bf', '#d8e1ec', '#f3f8ff', '#fff'],
};
const tau = Math.PI * 2;
const faces = new Map();

function gradient(g, metal, ...steps) {
  steps.forEach((v, i) => g.addColorStop(i / (steps.length - 1), metal[v]));
  return g;
}

// Cache the finely machined surfaces. Only projection and light change per frame.
function mint(finish) {
  const key = finish;
  if (faces.has(key)) return faces.get(key);
  const metal = metals[finish];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 900;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.translate(450, 450);
  const radial = (...steps) => gradient(c.createConicGradient(-.42, 0, 0), metal, ...steps);
  const bevel = radial(2, 0, 2, 4, 3, 1, 0, 3, 5, 2, 4, 5, 2);
  const cut = radial(3, 5, 2, 0, 1, 4, 5, 2, 0, 2, 1, 3, 3);
  function disk(r, fill) {
    c.beginPath();
    c.arc(0, 0, r, 0, tau);
    c.fillStyle = fill;
    c.fill();
  }
  disk(450, bevel);
  disk(446, radial(1, 3, 2, 1, 0, 2, 5, 4, 2, 1));
  disk(431, cut);
  disk(425, '#100c0b');
  disk(414, bevel);
  // A dark brushed field lets the polished relief catch the light.
  const field = c.createLinearGradient(-310, -350, 250, 300);
  field.addColorStop(0, '#14110f');
  field.addColorStop(.24, metal[1]);
  field.addColorStop(.52, '#211a17');
  field.addColorStop(.78, '#100e0e');
  field.addColorStop(1, metal[0]);
  disk(410, field);
  const lip = c.createRadialGradient(0, 12, 310, 0, 12, 418);
  lip.addColorStop(0, '#08060400');
  lip.addColorStop(1, '#080604ec');
  disk(411, lip);
  c.save();
  for (let i = 0; i < 128; i++) {
    c.rotate(tau / 128);
    c.fillStyle = '#0009';
    c.fillRect(-3, -400, 7, 39);
    c.globalAlpha = .55 + .28 * Math.cos(i * tau / 64);
    c.fillStyle = metal[4];
    c.fillRect(-3, -402, 3, 37);
    c.globalAlpha = 1;
  }
  c.restore();
  {
    const die = document.createElement('canvas');
    const size = 550;
    die.width = die.height = size;
    const d = die.getContext('2d');
    // Blog Wrapped's RSS strokes, without the sticker backing.
    d.save();
    d.scale(19, 19);
    d.translate(-9, -8);
    d.lineCap = 'round';
    d.lineWidth = 4.1;
    d.stroke(new Path2D('M14 13A19 19 0 0 1 33 32M14 21.5A10.5 10.5 0 0 1 24.5 32'));
    d.beginPath();
    d.arc(14.7, 31, 3.1, 0, tau);
    d.fill();
    d.restore();
    d.globalCompositeOperation = 'source-atop';
    function stamp(fill, x, y) {
      d.fillStyle = fill;
      d.fillRect(0, 0, size, size);
      c.drawImage(die, x - size / 2 + 12, y - size / 2 - 40);
    }
    c.shadowColor = '#170900cc';
    c.shadowBlur = 20;
    c.shadowOffsetY = 14;
    stamp(metal[0], 20, 22);
    c.shadowColor = 'transparent';
    const wall = gradient(d.createLinearGradient(0, 90, 480, 350), metal, 1, 0, 3, 1, 0, 2);
    for (let y = 20; y >= 0; y -= 2) stamp(wall, y * .95, y);
    stamp(metal[5], -3, -5);
    stamp(gradient(d.createLinearGradient(5, 92, 490, 530), metal, 2, 5, 3, 1, 3, 4, 2), 0, 0);
  }

  // Shared radial grain keeps the brush marks stable across renders and metals.
  const pixels = c.getImageData(0, 0, 900, 900);
  const data = pixels.data;
  let seed = 41;
  const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296) - .5;
  const grooves = Array.from({length: 901}, noise);
  for (let y = -450, i = 0; y < 450; y++) {
    for (let x = -450; x < 450; x++, i += 4) {
      if (!data[i+3]) continue;
      const r = Math.sqrt(x*x + y*y);
      const grain = grooves[Math.floor(r * 2)] * 14 + noise() * 10;
      for (let j = i; j < i + 3; j++) data[j] += grain;
    }
  }
  c.putImageData(pixels, 0, 0);
  faces.set(key, canvas);
  return canvas;
}

// Orthographic projection of a reeded cylinder, in units of one face radius.
export function drawCoin(c, finish, yaw = .76, roll = .76, light = 0) {
  const metal = metals[finish];
  const cosine = Math.cos(yaw);
  const width = Math.abs(cosine);
  const depth = .17 * Math.abs(Math.sin(yaw));
  const side = Math.sign(Math.sin(yaw) * cosine);
  c.save();
  c.rotate(roll);
  if (depth > .001) {
    c.save();
    c.scale(side, 1);
    const light = gradient(c.createLinearGradient(0,-1,0,1), metal, 2,4,1,0,2,4,2,1,0,1,3,1);
    // Clip the reeds to the two projected rims, including at grazing angles.
    c.beginPath();
    c.ellipse(depth/2, 0, width, 1, 0, -Math.PI/2, Math.PI/2);
    c.ellipse(-depth/2, 0, width, 1, 0, Math.PI/2, -Math.PI/2, true);
    c.closePath();
    c.fillStyle = light;
    c.fill();
    c.clip();
    // Sample equal angular steps so the flutes narrow toward the silhouette.
    const step = tau / 144;
    const phase = (yaw % step);
    for (let i = -37; i <= 36; i++) {
      const a = Math.max(-Math.PI/2, i * step + phase);
      const b = Math.min(Math.PI/2, (i+1) * step + phase);
      if (b <= a) continue;
      const x = width * Math.cos((a+b)/2) - depth/2;
      const y = Math.sin(a), h = Math.sin(b) - y;
      c.fillStyle = '#100705a8';
      c.fillRect(-1, y, 2, h*.34);
      c.fillStyle = '#fff7de94';
      c.fillRect(-1, y+h*.4, 2, h*.19);
      c.fillStyle = '#160a0666';
      c.fillRect(x, y, depth*.22, h+.002);
    }
    c.restore();
  }
  if (width > .001) {
    c.translate(-side*depth/2, 0);
    c.scale(width, 1);
    c.rotate(-roll + .06);
    c.drawImage(mint(finish), -1, -1, 2, 2);
    c.beginPath();
    c.arc(0, 0, 1, 0, tau);
    c.clip();
    const sweep = .65 * Math.sin(yaw * 2 - 1.9) + light;
    const reflection = c.createLinearGradient(sweep-.85,-.44,sweep+.85,.44);
    ['#10050045','#fff8e900','#fffbea43','#fff8e900','#13070050'].forEach((color,i) =>
      reflection.addColorStop(i/4, color));
    c.fillStyle = reflection;
    c.fillRect(-1,-1,2,2);
    // Specular highlights travel along opposite edges of the raised rim.
    c.globalCompositeOperation = 'screen';
    for (const angle of [4.1 + sweep, 1.05 + sweep]) {
      const x = .97 * Math.cos(angle), y = .97 * Math.sin(angle);
      const flare = c.createRadialGradient(x, y, 0, x, y, .32);
      flare.addColorStop(0, metal[5]);
      flare.addColorStop(.22, metal[3] + '95');
      flare.addColorStop(1, metal[2] + '00');
      c.fillStyle = flare;
      c.fillRect(x - .32, y - .32, .64, .64);
    }
  }
  c.restore();
}

export function createCoin(button) {
  const c = button.querySelector('canvas').getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const rest = .76;
  let finish = 'copper';
  let yaw = rest, roll = rest, targetYaw = rest, targetRoll = rest;
  let frame = null, lastTime = 0, spin = null, loading = false, loadingStarted = 0;

  function paint() {
    c.setTransform(440, 0, 0, 440, 450, 450);
    c.clearRect(-2, -2, 4, 4);
    // Reflections follow the orientation, independent of the CSS float.
    const reflection = .95 * Math.sin(yaw - rest) + 1.45 * (roll - rest);
    drawCoin(c, finish, yaw, roll, reflection);
  }

  function tick(now) {
    frame = null;
    const dt = Math.max(0, now - lastTime);
    lastTime = now;
    if (loading && !reduced.matches) {
      yaw += Math.min(40, dt) * 0.0032;
      roll = rest + Math.sin((now - loadingStarted) * 0.002) * 0.08;
    } else if (spin) {
      const t = Math.min(1, Math.max(0, now - spin.start) / 1050);
      const ease = 1 - (1 - t) ** 3;
      yaw = spin.yaw + (rest + tau - spin.yaw) * ease;
      roll = spin.roll + (rest - spin.roll) * ease;
      if (t === 1) {
        spin = null;
        yaw = roll = rest;
      }
    } else {
      // Exponential smoothing keeps the same response at different refresh rates.
      const follow = 1 - Math.exp(-dt / 52);
      yaw += (targetYaw - yaw) * follow;
      roll += (targetRoll - roll) * follow;
      if (Math.abs(targetYaw - yaw) + Math.abs(targetRoll - roll) < .0004) {
        yaw = targetYaw;
        roll = targetRoll;
      }
    }
    paint();
    if (loading || spin || yaw !== targetYaw || roll !== targetRoll) frame = requestAnimationFrame(tick);
  }

  function aim(x = 0, y = 0) {
    targetYaw = rest - x * .22;
    targetRoll = rest + y * .18;
    if (frame === null && (loading || spin || yaw !== targetYaw || roll !== targetRoll)) {
      lastTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  button.addEventListener('pointermove', event => {
    if (loading || spin || event.pointerType === 'touch' || reduced.matches) return;
    const box = button.getBoundingClientRect();
    aim(2 * (event.clientX - box.left) / box.width - 1,
        2 * (event.clientY - box.top) / box.height - 1);
  });
  button.addEventListener('pointerleave', () => {
    if (!loading) aim();
  });
  button.addEventListener('pointercancel', () => {
    if (!loading) aim();
  });
  button.addEventListener('click', () => {
    if (loading || spin || reduced.matches) return;
    spin = { start: performance.now(), yaw, roll };
    aim();
  });
  reduced.addEventListener('change', () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = spin = null;
    loading = false;
    yaw = roll = targetYaw = targetRoll = rest;
    paint();
  });
  paint();
  return {
    setFinish(value) { finish = value; paint(); },
    setLoading(active) {
      const next = Boolean(active);
      if (next === loading) return;
      loading = next;
      if (loading) {
        spin = null;
        loadingStarted = performance.now();
        if (!reduced.matches && frame === null) {
          lastTime = loadingStarted;
          frame = requestAnimationFrame(tick);
        }
      } else {
        const delta = ((yaw - rest) % tau + tau) % tau;
        yaw = rest + (delta > Math.PI ? delta - tau : delta);
        aim();
      }
    },
  };
}
