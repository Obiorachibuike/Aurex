import type { ComponentPropsWithoutRef, CSSProperties, ElementType, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Every effect is independently available as a CSS class and as a typed component variant. */
export const METALLIC_VARIANTS = [
  "metallic-gold",
  "metallic-linear",
  "metallic-radial",
  "metallic-shimmer",
  "metallic-liquid",
  "metallic-glow",
  "metallic-pulse",
  "metallic-sweep",
  "metallic-3d",
  "metallic-aurora",
] as const;

export type MetallicVariant = (typeof METALLIC_VARIANTS)[number];

type MetallicOwnProps<T extends ElementType> = {
  /** HTML element to render. Defaults to an inline span. */
  as?: T;
  /** Visual treatment. Each variant also exists as a standalone CSS class. */
  variant?: MetallicVariant;
  /** Animation duration in seconds. Static variants ignore this. */
  animationSpeed?: number;
  /** Glow strength from 0 (off) to 1 (full). */
  glowIntensity?: number;
  /** CSS linear-gradient direction, for example "115deg" or "to right". */
  gradientDirection?: string | number;
  /** Radial highlight position, for example "30% 25%". */
  gradientPosition?: string;
  /** Radial background size, for example "150% 150%". */
  gradientSize?: string;
  /** Keep the metallic treatment but disable all animation. */
  static?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
};

export type MetallicTextProps<T extends ElementType = "span"> = MetallicOwnProps<T> & Omit<ComponentPropsWithoutRef<T>, keyof MetallicOwnProps<T>>;

type MetallicStyle = CSSProperties & {
  "--metallic-duration"?: string;
  "--metallic-glow"?: number;
  "--metallic-angle"?: string;
  "--metallic-radial-position"?: string;
  "--metallic-radial-size"?: string;
};

function positiveNumber(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * AVALON metallic typography.
 *
 * Server-component safe: visual effects are pure CSS, text remains real DOM text,
 * and no browser-only APIs or animation loops are required. The effect clips a
 * multi-stop gold gradient to the glyphs, with a solid gold fallback for older
 * browsers and forced-colors mode.
 *
 * @example
 * <MetallicText variant="metallic-shimmer" as="h1">AVALON</MetallicText>
 * <MetallicText variant="metallic-radial" gradientPosition="30% 25%">Premium</MetallicText>
 * <MetallicText variant="metallic-pulse" animationSpeed={6} glowIntensity={0.4}>Live</MetallicText>
 */
export function MetallicText<T extends ElementType = "span">({
  as,
  variant = "metallic-gold",
  animationSpeed,
  glowIntensity,
  gradientDirection,
  gradientPosition,
  gradientSize,
  static: staticMode = false,
  className,
  style,
  children,
  ...rest
}: MetallicTextProps<T>) {
  const Component = (as ?? "span") as ElementType;
  const metallicStyle: MetallicStyle = { ...style };

  if (positiveNumber(animationSpeed)) metallicStyle["--metallic-duration"] = `${animationSpeed}s`;
  if (typeof glowIntensity === "number" && Number.isFinite(glowIntensity)) {
    metallicStyle["--metallic-glow"] = Math.min(1, Math.max(0, glowIntensity));
  }
  if (typeof gradientDirection === "number" && Number.isFinite(gradientDirection)) {
    metallicStyle["--metallic-angle"] = `${gradientDirection}deg`;
  } else if (typeof gradientDirection === "string" && gradientDirection.trim()) {
    metallicStyle["--metallic-angle"] = gradientDirection.trim();
  }
  if (gradientPosition?.trim()) metallicStyle["--metallic-radial-position"] = gradientPosition.trim();
  if (gradientSize?.trim()) metallicStyle["--metallic-radial-size"] = gradientSize.trim();

  return (
    <Component
      {...rest}
      className={cn("metallic-text", variant, staticMode && "metallic-static", className)}
      style={metallicStyle}
      data-metallic-variant={variant}
      data-metallic-static={staticMode ? "true" : undefined}
    >
      {children}
    </Component>
  );
}