const menu = document.querySelector('.menu');
document.addEventListener('click', event => {
  const open = menu.contains(event.target) && menu.getAttribute('aria-expanded') === 'false';
  menu.setAttribute('aria-expanded', open);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    menu.setAttribute('aria-expanded', 'false');
    menu.focus();
  }
});

const routes = {
  Claude: 'Claude Code handles the request using your Claude login.',
  Gemini: 'Gemini requests go through the Google Antigravity CLI using your Google login.',
  Grok: 'Grok Build handles the request using your Grok login.',
  Copilot: 'The Copilot CLI handles the request using your GitHub login and your Copilot plan.',
  Nemotron: 'The bridge sends the request to NVIDIA or OpenRouter using your API key. Other providers’ keys work the same way.',
  GPT: 'The bridge forwards the request to OpenAI using your ChatGPT login.',
};

const models = document.querySelectorAll('.window button');
function selectModel(button) {
  for (const model of models) model.setAttribute('aria-pressed', model === button);
  document.querySelector('#route').textContent = routes[button.textContent];
}
selectModel(document.querySelector('.window button[aria-pressed=true]'));
document.querySelector('.announcement').addEventListener('click', () => selectModel(document.querySelector('#copilot')));
for (const button of models) {
  button.addEventListener('click', () => selectModel(button));
}

const copy = document.querySelector('.command button');
const feedback = document.querySelector('.command span');
let clearFeedback;
copy.addEventListener('click', async () => {
  const command = document.querySelector('code');
  try {
    await navigator.clipboard.writeText(command.textContent);
    feedback.textContent = 'Copied!';
  } catch {
    window.getSelection().selectAllChildren(command);
    feedback.textContent = 'Select and copy the command manually';
  }
  clearTimeout(clearFeedback);
  clearFeedback = setTimeout(() => { feedback.textContent = ''; }, 3000);
});

// Each ribbon is a family of curves interpolated between two edges.
// Draw once per size change and move the finished layer during scroll.
const canvas = document.querySelector('canvas');
function drawWaves() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = Math.min(window.devicePixelRatio, 2);
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const amplitude = Math.min(height / 520, width / 870);
  ctx.translate(0, height * .52);

  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  glow.addColorStop(0, '#4988ff50');
  glow.addColorStop(1, '#71ceff00');
  for (const x of [.05, .5, .95]) {
    ctx.save();
    ctx.translate(width * x, 6);
    ctx.scale(width * .42, amplitude * 218);
    ctx.fillStyle = glow;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  // Keep the filaments and points of light stable as the viewport changes.
  let seed = 31;
  function random() {
    seed = seed * 16807 % 2147483647;
    return seed / 2147483647;
  }

  function ribbon(top, bottom, color, count) {
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    color.forEach((value, index) => gradient.addColorStop(index / (color.length - 1), value));
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      const y = top.map((value, j) => (value + (bottom[j] - value) * t) * amplitude);
      ctx.beginPath();
      ctx.moveTo(-2, y[0]);
      ctx.bezierCurveTo(width * .19, y[1], width * .26, y[2], width / 2, y[3]);
      ctx.bezierCurveTo(width * .74, y[3] * 2 - y[2], width * .82, y[4], width + 2, y[5]);
      ctx.lineWidth = .35 + random() * .85;
      ctx.globalAlpha = (.3 + .7 * Math.sin(Math.PI * t)) * (.34 + random() * .66);
      ctx.strokeStyle = i % 8 === 0 ? '#fff' : gradient;
      ctx.stroke();
    }
  }
  const blue = ['#6caaff', '#1f69ff', '#91deff', '#3973ff', '#1254fa', '#56caff', '#357aff'];
  const mist = ['#629dff99', '#338eff80', '#adebff', '#387eff99', '#55baff99'];
  ribbon([-170, -280, 190, 32, -242, -138], [80, -50, -80, 26, 135, 25], mist, 58);
  ribbon([138, -164, -115, 4, 171, -66], [-90, -220, 122, -17, -120, 80], blue, 112);
  ribbon([-35, -254, 144, 12, -212, 12], [102, -74, 38, -30, -12, 124], blue, 132);
  ribbon([-13, 180, 98, -6, -136, 95], [163, 289, -94, 5, 100, -80], mist, 70);
  ribbon([65, 162, -12, -26, 190, -36], [20, 250, 23, -16, 224, 37], blue, 65);
  ctx.globalAlpha = 1;
  for (let i = 0; i < width * .48; i++) {
    const x = random() * width;
    const y = (random() + random() - 1) * 220 * amplitude;
    ctx.fillStyle = i % 4 ? '#fff' : '#3e8eff99';
    ctx.beginPath();
    ctx.arc(x, y, random() * 1.7, 0, Math.PI * 2);
    ctx.fill();
  }
}
new ResizeObserver(drawWaves).observe(canvas);

const motion = matchMedia('(prefers-reduced-motion: no-preference)');
const tiles = document.querySelector('.tiles');
function scrollArt() {
  const offset = Math.min(window.scrollY, window.innerHeight);
  tiles.style.translate = '0 ' + (-offset * .085) + 'px';
  canvas.style.translate = '0 ' + (offset * .055) + 'px';
}
function updateMotion() {
  if (motion.matches) {
    window.addEventListener('scroll', scrollArt, { passive: true });
    scrollArt();
  } else {
    window.removeEventListener('scroll', scrollArt);
    tiles.style.translate = canvas.style.translate = '';
  }
}
motion.addEventListener('change', updateMotion);
updateMotion();

const reveal = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    reveal.unobserve(entry.target);
    if (motion.matches) {
      entry.target.animate([{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }],
        { duration: 600, easing: 'cubic-bezier(.23,1,.32,1)' });
    }
  }
}, { threshold: .08 });
document.querySelectorAll('.reveal').forEach(section => reveal.observe(section));
