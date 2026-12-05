import { Canvas, colorScheme, token, type CanvasRenderingContext2D } from "nsh";

export interface NavidogMarkProps {
  /** Square size in points (default 48). */
  size?: number;
  /** Optional muted tone for subtle empty states. */
  muted?: boolean;
  class?: string;
}

/**
 * Minimalist geometric Navidog line-art mark.
 * Reserved exclusively for welcome, empty states, About, and app branding.
 */
export function NavidogMark(props: NavidogMarkProps) {
  const size = () => props.size ?? 48;

  const draw = (ctx: CanvasRenderingContext2D) => {
    const s = size();
    // Subscribe to scheme changes so the stroke repaints on light/dark toggle.
    colorScheme();
    const stroke = props.muted ? token("muted-foreground") : token("foreground");
    const accent = token("primary");

    ctx.clearRect(0, 0, s, s);
    ctx.save();
    const scale = s / 64;
    ctx.scale(scale, scale);

    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2.8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Left pointed ear
    ctx.beginPath();
    ctx.moveTo(18, 25);
    ctx.lineTo(13, 10);
    ctx.lineTo(27, 17);
    ctx.stroke();

    // Right pointed ear
    ctx.beginPath();
    ctx.moveTo(46, 25);
    ctx.lineTo(51, 10);
    ctx.lineTo(37, 17);
    ctx.stroke();

    // Clean rounded snout/head silhouette
    ctx.beginPath();
    ctx.moveTo(16, 25);
    ctx.quadraticCurveTo(32, 14, 48, 25);
    ctx.quadraticCurveTo(53, 39, 44, 48);
    ctx.quadraticCurveTo(32, 54, 20, 48);
    ctx.quadraticCurveTo(11, 39, 16, 25);
    ctx.stroke();

    // Minimal compass collar accent under chin
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(24, 52);
    ctx.quadraticCurveTo(32, 56, 40, 52);
    ctx.stroke();

    // Eyes
    ctx.fillStyle = stroke;
    ctx.beginPath();
    ctx.arc(25, 32, 2.2, 0, Math.PI * 2);
    ctx.arc(39, 32, 2.2, 0, Math.PI * 2);
    ctx.fill();

    // Nose
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(29, 38);
    ctx.lineTo(35, 38);
    ctx.lineTo(32, 42);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  };

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      accessibilityLabel="Navidog"
      draw={draw}
    />
  );
}
