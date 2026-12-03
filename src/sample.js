// A built-in test picture: a three-tone teddy face with thin outline and
// smile lines, so fills, centerlines and shade order all show up at once.
export const SAMPLE_NAME = 'teddy.svg';
export const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 360" width="800" height="720">
  <g stroke="#2a1a10" stroke-width="10">
    <circle cx="95" cy="95" r="60" fill="#8a5a33"/>
    <circle cx="305" cy="95" r="60" fill="#8a5a33"/>
  </g>
  <circle cx="95" cy="95" r="30" fill="#dcb98e"/>
  <circle cx="305" cy="95" r="30" fill="#dcb98e"/>
  <circle cx="200" cy="200" r="140" fill="#8a5a33" stroke="#2a1a10" stroke-width="10"/>
  <ellipse cx="200" cy="252" rx="72" ry="54" fill="#dcb98e"/>
  <circle cx="150" cy="172" r="17" fill="#2a1a10"/>
  <circle cx="250" cy="172" r="17" fill="#2a1a10"/>
  <ellipse cx="200" cy="230" rx="25" ry="18" fill="#2a1a10"/>
  <path d="M200 246 v16 M166 266 q34 28 68 0" fill="none" stroke="#2a1a10" stroke-width="7" stroke-linecap="round"/>
</svg>`;
