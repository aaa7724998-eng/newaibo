/** The old hamster who stands in for the user. Drawn as lines, so it stays sharp at any size. */

export type HamsterMood = 'plain' | 'laugh' | 'ask' | 'tired' | 'shock' | 'warm';

const MOODS: ReadonlyArray<readonly [HamsterMood, RegExp]> = [
  ['laugh', /哈哈|笑死|XD|好笑|嘻嘻|呵呵/i],
  ['shock', /真的假的|蛤|靠|天啊|竟然|不會吧|嚇|[!！]{2,}|[?？][!！]/],
  ['tired', /累|睏|想睡|好煩|難過|加班|值班|不舒服|頭痛|晚安|唉/],
  ['ask', /[?？]$|嗎$|呢$|你呢|什麼|怎麼|幹嘛/],
  ['warm', /太好了|喜歡|謝謝|開心|越來越好|可愛|厲害|期待|放假|[!！]$/],
];

export function hamsterMood(text: string): HamsterMood {
  const line = text.trim();
  return MOODS.find(([, rule]) => rule.test(line))?.[0] ?? 'plain';
}

const line = (d: string, width = 14) => `<path d="${d}" fill="none" stroke-width="${width}"/>`;

const EYES: Record<HamsterMood, string> = {
  plain: line('M262 303Q280 299 300 301M392 309Q414 312 438 318', 22),
  laugh: line('M256 312L280 288L304 308M388 318L414 294L438 322', 13),
  warm: line('M256 308Q280 280 304 306M388 316Q414 290 440 320', 13),
  ask: '<circle cx="280" cy="302" r="15" fill="#17151a" stroke="none"/><circle cx="414" cy="310" r="15" fill="#17151a" stroke="none"/>',
  shock: '<circle cx="278" cy="300" r="25" fill="#fff" stroke-width="9"/><circle cx="414" cy="310" r="25" fill="#fff" stroke-width="9"/><circle cx="278" cy="300" r="6" fill="#17151a" stroke="none"/><circle cx="414" cy="310" r="6" fill="#17151a" stroke="none"/>',
  tired: line('M256 314L302 298M392 304L438 324', 13),
};

const EXTRAS: Record<HamsterMood, string> = {
  plain: '',
  laugh: line('M196 190L172 160M590 214L622 190M612 262L650 254', 12),
  warm: '<g fill="#ff8fb8" stroke="none"><ellipse cx="236" cy="346" rx="22" ry="13"/><ellipse cx="470" cy="358" rx="26" ry="14"/></g>',
  ask: `${line('M600 196Q604 150 646 156Q690 166 672 206Q650 230 648 256', 17)}<circle cx="647" cy="290" r="11" fill="#17151a" stroke="none"/>`,
  shock: line('M604 150L596 232M654 160L632 238', 18),
  tired: '<path d="M560 176Q524 232 556 250Q594 252 560 176Z" fill="#8fd3f4" stroke-width="9"/>',
};

export function hamsterSvg(mood: HamsterMood): string {
  return `<svg class="hamster" viewBox="80 135 640 650" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
<g stroke="#17151a" stroke-linecap="round" stroke-linejoin="round">
<path d="M-400 740Q60 640 420 656Q700 640 774 706V1100H-400Z" fill="#4a4b50" stroke-width="16"/>
<path class="hamster-body" d="M206 398Q182 372 190 324Q206 268 262 236Q286 178 324 180Q350 186 370 210Q420 218 466 218Q500 192 536 210Q556 238 554 286Q572 336 598 394Q640 480 628 560Q612 630 560 656H250Q186 604 188 498Q188 440 206 398Z" fill="#dcd3ca" stroke-width="16"/>
<path d="M200 390Q186 340 214 298Q240 260 272 244Q292 192 322 192Q344 196 366 222Q420 230 468 230Q500 206 528 218Q546 250 540 310Q528 420 430 432Q300 446 200 390ZM440 470Q520 400 574 446Q600 540 520 556Q440 560 430 530Z" fill="#f7f3e8" stroke="none"/>
${line('M400 440Q470 446 520 380', 6)}
${EYES[mood]}
<path d="M242 412Q272 346 318 352Q334 360 330 384Q300 412 242 412ZM332 384Q330 360 354 354Q396 362 418 428Q352 418 332 384Z" fill="#fff" stroke-width="9"/>
${line('M362 516V676', 38)}<path d="M362 520V672" fill="none" stroke="#6b4636" stroke-width="18"/>${line('M316 510Q350 500 396 512', 36)}<path d="M318 509Q350 501 394 511" fill="none" stroke="#6b4636" stroke-width="16"/>
<g fill="#f2a3ab" stroke-width="10"><ellipse cx="286" cy="478" rx="34" ry="23" transform="rotate(35 286 478)"/><ellipse cx="412" cy="492" rx="32" ry="22" transform="rotate(-18 412 492)"/><ellipse cx="286" cy="658" rx="38" ry="24" transform="rotate(-22 286 658)"/><ellipse cx="454" cy="660" rx="27" ry="32" transform="rotate(16 454 660)"/></g>
<g class="hamster-shake">${line('M104 500L88 528L104 548L90 572M140 502L126 526L144 548L132 574M640 372L660 392L648 408L668 434M684 362L702 380L692 396L714 420', 11)}</g>
${EXTRAS[mood]}</g></svg>`;
}
