/**
 * 100% Procedural Favicon, Apple Touch Icon & Browser Theme-Color Generator for Little Home.
 * Renders a crisp miniature stoneware-plate cottage emblem in Day or Moonlit Night mode
 * and keeps the browser tab icon & iPadOS Safari status bar color synced with the scene!
 */

function drawMiniatureEmblem(size: number, isNight: boolean): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  const s = size / 64;
  ctx.save();
  ctx.scale(s, s);

  // Rounded backdrop (warm stoneware studio in Day, deep midnight indigo at Night)
  const r = 14;
  ctx.beginPath();
  ctx.roundRect(0, 0, 64, 64, r);
  ctx.closePath();
  ctx.clip();

  const bg = ctx.createRadialGradient(32, 22, 4, 32, 34, 46);
  if (isNight) {
    bg.addColorStop(0, '#222d46');
    bg.addColorStop(1, '#121928');
  } else {
    bg.addColorStop(0, '#cfc5b5');
    bg.addColorStop(1, '#b4a895');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 64, 64);

  // Sun / crescent moon accent
  if (isNight) {
    ctx.fillStyle = '#dce8ff';
    ctx.beginPath();
    ctx.arc(48, 15, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1b253a';
    ctx.beginPath();
    ctx.arc(50.2, 13.6, 4.6, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = 'rgba(255, 241, 200, 0.85)';
    ctx.beginPath();
    ctx.arc(48, 15, 4.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Porcelain plate rim & soft shadow
  ctx.fillStyle = isNight ? 'rgba(6, 10, 18, 0.45)' : 'rgba(54, 46, 36, 0.22)';
  ctx.beginPath();
  ctx.ellipse(32, 49.5, 25.5, 8.2, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isNight ? '#adb9cf' : '#efebe3';
  ctx.beginPath();
  ctx.ellipse(32, 47.2, 25, 8.6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Miniature meadow island & cutaway rim
  ctx.fillStyle = isNight ? '#243222' : '#4a3d2d';
  ctx.beginPath();
  ctx.ellipse(32, 46.2, 21.4, 6.8, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isNight ? '#284029' : '#63803f';
  ctx.beginPath();
  ctx.moveTo(12, 44);
  ctx.quadraticCurveTo(32, 27, 52, 44);
  ctx.quadraticCurveTo(32, 52, 12, 44);
  ctx.closePath();
  ctx.fill();

  // Emerald / midnight river ribbon curving past the cottage
  ctx.fillStyle = isNight ? '#2c6490' : '#35a6ab';
  ctx.beginPath();
  ctx.moveTo(39, 35.5);
  ctx.quadraticCurveTo(42, 42, 38.5, 50.2);
  ctx.lineTo(44.8, 49.2);
  ctx.quadraticCurveTo(47.2, 42, 44, 36.2);
  ctx.closePath();
  ctx.fill();

  // Tiny evergreen silhouette rooted solidly into the left meadow
  ctx.fillStyle = isNight ? '#16271c' : '#2d4a26';
  ctx.beginPath();
  ctx.moveTo(16, 22);
  ctx.lineTo(11, 42.5);
  ctx.lineTo(21, 42.5);
  ctx.closePath();
  ctx.fill();

  // Chimney + gentle curling woodsmoke
  ctx.strokeStyle = isNight ? 'rgba(218, 228, 245, 0.72)' : 'rgba(250, 248, 243, 0.85)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(24, 22);
  ctx.bezierCurveTo(24, 18.5, 27.5, 18, 27, 14.5);
  ctx.bezierCurveTo(26.6, 12.2, 28.8, 10.5, 29.5, 9);
  ctx.stroke();

  ctx.fillStyle = isNight ? '#58565d' : '#7b7166';
  ctx.fillRect(21.5, 23.5, 4.6, 9.5);

  // Fieldstone cottage body & mossy pitched roof
  ctx.fillStyle = isNight ? '#7a6c60' : '#a39789';
  ctx.beginPath();
  ctx.moveTo(19, 32);
  ctx.lineTo(29.5, 22.8);
  ctx.lineTo(40, 32);
  ctx.lineTo(40, 44.2);
  ctx.lineTo(19, 44.2);
  ctx.closePath();
  ctx.fill();

  // Roof eaves
  ctx.strokeStyle = isNight ? '#3d5427' : '#73913c';
  ctx.lineWidth = 3.8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(16.8, 33.4);
  ctx.lineTo(29.5, 21.8);
  ctx.lineTo(42.2, 33.4);
  ctx.stroke();

  // Warm glowing hearth window
  if (isNight) {
    const winGlow = ctx.createRadialGradient(29.5, 37.5, 1.2, 29.5, 37.5, 8.5);
    winGlow.addColorStop(0, 'rgba(255, 206, 102, 0.55)');
    winGlow.addColorStop(1, 'rgba(255, 178, 70, 0)');
    ctx.fillStyle = winGlow;
    ctx.beginPath();
    ctx.arc(29.5, 37.5, 8.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = isNight ? '#ffd06b' : '#f2c162';
  ctx.beginPath();
  ctx.roundRect(26.8, 34.4, 5.4, 6.2, 1.2);
  ctx.fill();

  ctx.restore();
  return c.toDataURL('image/png');
}

let dayIconUrl = '';
let nightIconUrl = '';
let appleTouchInitialized = false;

export function updateProceduralFavicon(isNight: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    if (!dayIconUrl) dayIconUrl = drawMiniatureEmblem(64, false);
    if (!nightIconUrl) nightIconUrl = drawMiniatureEmblem(64, true);

    const iconUrl = isNight ? nightIconUrl : dayIconUrl;
    if (iconUrl) {
      let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.type = 'image/png';
      link.href = iconUrl;
    }

    if (!appleTouchInitialized) {
      appleTouchInitialized = true;
      const touchUrl = drawMiniatureEmblem(180, false);
      if (touchUrl) {
        let appleLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
        if (!appleLink) {
          appleLink = document.createElement('link');
          appleLink.rel = 'apple-touch-icon';
          document.head.appendChild(appleLink);
        }
        appleLink.href = touchUrl;
      }
    }

    const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.content = isNight ? '#141c2c' : '#bfb4a3';
    }
  } catch {
    // Fallback to static public/favicon.svg silently if canvas data URLs are restricted
  }
}
