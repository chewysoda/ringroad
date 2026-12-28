const LABEL = { left: '←', right: '→', space: 'SPACE' };
const PERFECT = .11, GOOD = .23, EARLY = .5;

// The planet drift: a lap of the planet held together by key prompts that land on the beat.
export class Orbit {
  constructor(root) {
    this.root = root;
    this.key = root.querySelector('.key');
    this.ring = root.querySelector('.ring');
    this.next = root.querySelector('.next');
    this.word = root.querySelector('.word');
    this.active = false;
  }

  start(now, { bpm, lastKick, level, dir, touch }) {
    const beat = 60 / bpm, gap = Math.max(1, Math.round(Math.max(.72, 1.1 - level * .1) / beat)) * beat;
    const count = Math.min(14, 9 + level);
    const soonest = now + 2.6;
    const first = lastKick + Math.ceil((soonest - lastKick) / beat) * beat;
    const kinds = touch ? ['left', 'right'] : ['left', 'right', 'left', 'right', 'space'];
    this.prompts = Array.from({ length: count }, (_, i) => ({ at: first + i * gap, kind: kinds[Math.floor(Math.random() * kinds.length)] }));
    this.gap = gap; this.begin = now; this.end = first + (count - 1) * gap + 1.1;
    this.dir = dir; this.i = 0; this.hits = 0; this.perfects = 0; this.chain = 0; this.wordUntil = 0; this.shown = null;
    this.active = true;
    this.root.hidden = false;
    this.root.dataset.side = dir > 0 ? 'left' : 'right';
    this.word.textContent = '';
  }
  stop() { this.active = false; this.root.hidden = true; }
  get progress() { return Math.min(1, (this.now - this.begin) / (this.end - this.begin)); }

  judge(result) {
    const p = this.prompts[this.i++];
    if (result === 'miss') this.chain = 0;
    else { this.hits++; this.chain++; if (result === 'perfect') this.perfects++; }
    this.word.textContent = { perfect: 'Perfect', good: 'Good', miss: 'Missed' }[result];
    this.word.dataset.r = result;
    this.wordUntil = this.now + .5;
    this.onJudge(result, p.kind);
  }
  press(kind) {
    const p = this.prompts[this.i];
    if (!p) return;
    const off = Math.abs(p.at - this.now);
    if (off > EARLY) return;
    this.judge(kind !== p.kind || off > GOOD ? 'miss' : off <= PERFECT ? 'perfect' : 'good');
  }

  update(now) {
    this.now = now;
    const late = this.prompts[this.i];
    if (late && now - late.at > GOOD) this.judge('miss');
    const p = this.prompts[this.i];
    if (now > this.wordUntil) this.word.textContent = this.i === 0 && now < this.prompts[0].at - 1 ? 'Press as the ring closes' : '';
    this.key.hidden = this.ring.hidden = !p;
    if (p) {
      if (this.shown !== this.i) {
        this.shown = this.i;
        this.key.textContent = LABEL[p.kind];
        this.key.dataset.k = this.ring.dataset.k = p.kind;
        this.next.textContent = this.prompts.slice(this.i + 1, this.i + 4).map((q) => LABEL[q.kind]).join('   ');
      }
      const left = Math.max(0, p.at - now), window = Math.max(this.gap, 1);
      this.ring.style.transform = `scale(${1 + Math.min(1.4, left / window) * 1.5})`;
      this.ring.style.opacity = left > window * 1.4 ? 0 : 1;
      this.key.classList.toggle('now', left < PERFECT);
    } else this.next.textContent = '';
    return now >= this.end;
  }
}
