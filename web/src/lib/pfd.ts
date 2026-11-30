/**
 * Canvas primary flight display.
 *
 * Everything is drawn in device-independent CSS pixels; the caller sets a DPR
 * transform. The instrument is intentionally minimal: attitude, bank, heading,
 * altitude and speed, plus vertical speed in the DOM footer.
 */

const DEG = Math.PI / 180;
const MONO = '11px "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace';
const MONO_BOLD = '600 14px "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace';

export interface PfdState {
  pitch: number;
  roll: number;
  heading: number;
  altRel: number;
  speed: number;
  vsi: number;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawHeadingTape(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  heading: number,
) {
  ctx.save();
  ctx.fillStyle = "rgba(7,13,21,0.9)";
  ctx.fillRect(0, 0, width, height);
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();

  const pxPerDeg = Math.max(2.2, Math.min(5.5, (width - 160) / 90));
  for (let deg = 0; deg < 360; deg += 5) {
    const delta = ((deg - heading + 540) % 360) - 180;
    const x = width / 2 + delta * pxPerDeg;
    if (x < 18 || x > width - 18) continue;
    const major = deg % 30 === 0;
    ctx.strokeStyle = major
      ? "rgba(232,240,250,0.55)"
      : "rgba(232,240,250,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, height - (major ? 10 : 5));
    ctx.lineTo(x, height - 2);
    ctx.stroke();
    if (major && Math.abs(x - width / 2) > 34) {
      const label =
        deg === 0 ? "N" : deg === 90 ? "E" : deg === 180 ? "S" : deg === 270 ? "W" : String(deg);
      ctx.fillStyle = "rgba(232,240,250,0.78)";
      ctx.font = MONO;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(label, x, height - 12);
    }
  }

  // Track caret.
  ctx.fillStyle = "#43d3ff";
  ctx.beginPath();
  ctx.moveTo(width / 2, 15);
  ctx.lineTo(width / 2 - 5, 6);
  ctx.lineTo(width / 2 + 5, 6);
  ctx.closePath();
  ctx.fill();

  // Heading box under the caret.
  roundedRect(ctx, width / 2 - 27, height - 18, 54, 17, 4);
  ctx.fillStyle = "#0a1725";
  ctx.fill();
  ctx.strokeStyle = "rgba(67,211,255,0.65)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#e8f0fa";
  ctx.font = MONO;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    `${String(Math.round(((heading % 360) + 360) % 360)).padStart(3, "0")}°`,
    width / 2,
    height - 9,
  );
  ctx.restore();
}

function drawTape(
  ctx: CanvasRenderingContext2D,
  options: {
    x: number;
    y: number;
    width: number;
    height: number;
    value: number;
    step: number;
    unit: string;
    side: "left" | "right";
    decimals: number;
  },
) {
  const { x, y, width, height, value, step, unit, side, decimals } = options;
  const innerX = x + 3;
  const innerW = width - 6;

  ctx.save();
  roundedRect(ctx, innerX, y, innerW, height, 8);
  ctx.fillStyle = "rgba(6,11,18,0.82)";
  ctx.fill();
  ctx.strokeStyle = "rgba(120,170,220,0.18)";
  ctx.lineWidth = 1;
  ctx.stroke();

  roundedRect(ctx, innerX, y, innerW, height, 8);
  ctx.clip();

  const centerY = y + height / 2;
  const unitsVisible = 7;
  const pxPerUnit = height / (step * unitsVisible);
  const topValue = Math.ceil((value + (height / 2) / pxPerUnit) / step) * step;
  let v = topValue;
  let guard = 0;
  while (guard < 240) {
    guard += 1;
    const ty = centerY - (v - value) * pxPerUnit;
    if (ty < y - 14) break;
    if (ty <= y + height + 14) {
      const major = Math.abs(v / step) % 2 < 1e-6;
      ctx.strokeStyle = "rgba(200,220,245,0.34)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (side === "left") {
        ctx.moveTo(innerX + innerW - 8, ty);
        ctx.lineTo(innerX + innerW - (major ? 24 : 15), ty);
      } else {
        ctx.moveTo(innerX + 8, ty);
        ctx.lineTo(innerX + (major ? 24 : 15), ty);
      }
      ctx.stroke();
      if (major) {
        ctx.fillStyle = "rgba(232,240,250,0.78)";
        ctx.font = MONO;
        ctx.textBaseline = "middle";
        ctx.textAlign = side === "left" ? "right" : "left";
        ctx.fillText(
          String(Math.round(v)),
          side === "left" ? innerX + innerW - 28 : innerX + 28,
          ty,
        );
      }
    }
    v -= step;
    if (v < value - (height / 2) / pxPerUnit - step) break;
  }

  const boxW = innerW - 8;
  const boxH = 26;
  roundedRect(ctx, innerX + 4, centerY - boxH / 2, boxW, boxH, 6);
  ctx.fillStyle = "#0a1725";
  ctx.fill();
  ctx.strokeStyle = "rgba(67,211,255,0.7)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#e8f0fa";
  ctx.font = MONO_BOLD;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(value.toFixed(decimals), innerX + 4 + boxW / 2, centerY - 1);

  ctx.fillStyle = "rgba(143,166,194,0.8)";
  ctx.font = '9px "SFMono-Regular", ui-monospace, monospace';
  ctx.fillText(unit, innerX + 4 + boxW / 2, centerY + boxH / 2 + 10);
  ctx.restore();
}

/** Render one frame of the PFD. */
export function drawPfd(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: PfdState,
  live: boolean,
) {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#060b12";
  ctx.fillRect(0, 0, width, height);

  if (width < 120 || height < 120) return;
  if (!live) {
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, "#0a1420");
    gradient.addColorStop(1, "#060b12");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    return;
  }

  const tapeW = Math.max(46, Math.min(62, width * 0.155));
  const headerH = 34;
  const areaX = tapeW;
  const areaW = width - tapeW * 2;
  const areaY = headerH;
  const areaH = height - headerH - 6;
  if (areaW < 60 || areaH < 60) return;

  const cx = areaX + areaW / 2;
  const cy = areaY + areaH / 2;
  const ppd = Math.max(2.6, Math.min(5.2, areaH / 62));

  // --- Attitude -------------------------------------------------------
  ctx.save();
  ctx.beginPath();
  ctx.rect(areaX, areaY, areaW, areaH);
  ctx.clip();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-state.roll * DEG);
  ctx.translate(0, state.pitch * ppd);

  const reach = Math.max(width, height) * 2;
  const sky = ctx.createLinearGradient(0, -reach, 0, 0);
  sky.addColorStop(0, "#071c2c");
  sky.addColorStop(1, "#1a5d86");
  ctx.fillStyle = sky;
  ctx.fillRect(-reach, -reach, reach * 2, reach);

  const ground = ctx.createLinearGradient(0, 0, 0, reach);
  ground.addColorStop(0, "#5a4527");
  ground.addColorStop(1, "#20180f");
  ctx.fillStyle = ground;
  ctx.fillRect(-reach, 0, reach * 2, reach);

  ctx.beginPath();
  ctx.moveTo(-reach, 0);
  ctx.lineTo(reach, 0);
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.font = MONO;
  ctx.textBaseline = "middle";
  for (let pitch = -60; pitch <= 60; pitch += 5) {
    if (pitch === 0) continue;
    const y = -pitch * ppd;
    if (Math.abs(y) > areaH) continue;
    const major = pitch % 10 === 0;
    const half = major ? Math.min(areaW * 0.24, 86) : 17;
    ctx.strokeStyle = major
      ? "rgba(232,240,250,0.82)"
      : "rgba(232,240,250,0.4)";
    ctx.lineWidth = major ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(-half - 14, y);
    ctx.lineTo(-14, y);
    ctx.moveTo(14, y);
    ctx.lineTo(half + 14, y);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = "rgba(232,240,250,0.86)";
      ctx.textAlign = "right";
      ctx.fillText(String(Math.abs(pitch)), -half - 18, y);
      ctx.textAlign = "left";
      ctx.fillText(String(Math.abs(pitch)), half + 18, y);
    }
  }
  ctx.restore();

  // --- Bank scale -----------------------------------------------------
  const radius = Math.min(areaW, areaH) * 0.4;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = "rgba(232,240,250,0.3)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, radius, -150 * DEG, -30 * DEG);
  ctx.stroke();

  for (const bank of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const angle = (-90 + bank) * DEG;
    const inner = radius - (bank % 30 === 0 ? 9 : 5);
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    ctx.lineTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
    ctx.strokeStyle =
      bank === 0 ? "rgba(255,255,255,0.9)" : "rgba(232,240,250,0.45)";
    ctx.stroke();
  }

  const rollClamped = Math.max(-60, Math.min(60, state.roll));
  const pointerAngle = (-90 + rollClamped) * DEG;
  ctx.save();
  ctx.translate(
    Math.cos(pointerAngle) * (radius - 1),
    Math.sin(pointerAngle) * (radius - 1),
  );
  ctx.rotate(pointerAngle + Math.PI / 2);
  ctx.fillStyle = "#43d3ff";
  ctx.beginPath();
  ctx.moveTo(0, -6);
  ctx.lineTo(5, 2);
  ctx.lineTo(-5, 2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.restore();

  // --- Aircraft reference --------------------------------------------
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-44, 0);
  ctx.lineTo(-17, 0);
  ctx.moveTo(17, 0);
  ctx.lineTo(44, 0);
  ctx.moveTo(0, -6);
  ctx.lineTo(0, 6);
  ctx.stroke();
  ctx.fillStyle = "#ffcf5c";
  ctx.beginPath();
  ctx.arc(0, 0, 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.restore(); // attitude clip

  // --- Tapes ----------------------------------------------------------
  drawTape(ctx, {
    x: 0,
    y: areaY,
    width: tapeW,
    height: areaH,
    value: state.altRel,
    step: 10,
    unit: "M ALT",
    side: "left",
    decimals: 0,
  });
  drawTape(ctx, {
    x: width - tapeW,
    y: areaY,
    width: tapeW,
    height: areaH,
    value: state.speed,
    step: 2,
    unit: "M/S GS",
    side: "right",
    decimals: 1,
  });

  drawHeadingTape(ctx, width, headerH, state.heading);
}
