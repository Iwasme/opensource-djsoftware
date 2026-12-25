import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";

/**
 * Rellay's tones (the app's `--tone-*` tokens): one hue per category or
 * state, in four values. `bg` + `fg` tint a chip, `solid` fills a dot or
 * draws an icon, `strong` is text on the page. Grey has no hue.
 */
const TONE_HUE = { green: 150, teal: 195, sky: 230, blue: 250, indigo: 272, violet: 290, pink: 340, red: 25, orange: 55, yellow: 90, grey: null } as const;
type Tone = keyof typeof TONE_HUE;
const TONES = Object.keys(TONE_HUE) as Tone[];
const ROLES = ["bg", "fg", "solid", "strong"] as const;
type Role = (typeof ROLES)[number];

/** Lightness and chroma of each role, as in the app. Grey keeps the lightness and drops the chroma. */
const LIGHT: Record<Role, [number, number]> = { bg: [0.955, 0.04], fg: [0.4, 0.11], solid: [0.66, 0.16], strong: [0.5, 0.16] };
const DARK: Record<Role, [number, number]> = { bg: [0.28, 0.05], fg: [0.84, 0.09], solid: [0.72, 0.15], strong: [0.78, 0.12] };

/** OKLCH to the "r g b" form Tailwind's alpha modifiers need. */
function rgbTriplet(l: number, c: number, h: number): string {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const [L, M, S] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3);
  const linear = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return linear
    .map((v) => Math.min(1, Math.max(0, v)))
    .map((v) => Math.round((v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) * 255))
    .join(" ");
}

function toneVars(scale: Record<Role, [number, number]>): Record<string, string> {
  return Object.fromEntries(
    TONES.flatMap((tone) =>
      ROLES.map((role) => {
        const [l, c] = scale[role];
        const hue = TONE_HUE[tone];
        return [`--tone-${tone}-${role}`, hue === null ? rgbTriplet(l, 0, 0) : rgbTriplet(l, c, hue)];
      }),
    ),
  );
}

const tone = (name: Tone, role: Role) => `rgb(var(--tone-${name}-${role}) / <alpha-value>)`;

const toneColors = Object.fromEntries(TONES.flatMap((name) => ROLES.map((role) => [`tone-${name}-${role}`, tone(name, role)])));

/**
 * The pages colour states with Tailwind's own palette (`text-amber-400`,
 * `bg-emerald-500/15`), picked for a dark background. Each of those
 * palettes is answered by the Rellay tone of its hue: the light and dark
 * shades are the tone's text colour, 500 is its solid, and a 500 at 15%
 * lands on the tone's tint. So a hand-written amber pill is a yellow chip.
 */
const PALETTE_TONE: Record<string, Tone> = {
  green: "green", emerald: "green", lime: "green",
  teal: "teal", cyan: "teal",
  sky: "sky", blue: "blue", indigo: "indigo",
  violet: "violet", purple: "violet", fuchsia: "pink", pink: "pink", rose: "red", red: "red",
  orange: "orange", amber: "yellow", yellow: "yellow",
  slate: "grey", gray: "grey", zinc: "grey", neutral: "grey", stone: "grey",
};

const paletteColors = Object.fromEntries(
  Object.entries(PALETTE_TONE).map(([palette, name]) => [
    palette,
    {
      50: tone(name, "bg"), 100: tone(name, "bg"), 200: tone(name, "bg"),
      300: tone(name, "fg"), 400: tone(name, "fg"),
      500: tone(name, "solid"),
      600: tone(name, "fg"), 700: tone(name, "fg"), 800: tone(name, "fg"), 900: tone(name, "fg"), 950: tone(name, "fg"),
    },
  ]),
);

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)"],
        mono: ["var(--font-mono)"],
      },
      colors: {
        ...paletteColors,
        ...toneColors,
        border: "hsl(var(--border))",
        "border-strong": "hsl(var(--border-strong))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
          glow: "hsl(var(--primary-glow))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
      },
      transitionTimingFunction: {
        // One icon fading into another: fast out, long settle, no bounce.
        swap: "cubic-bezier(0.2, 0, 0, 1)",
      },
      keyframes: {
        "accordion-down": {
          from: {
            height: "0",
          },
          to: {
            height: "var(--radix-accordion-content-height)",
          },
        },
        "accordion-up": {
          from: {
            height: "var(--radix-accordion-content-height)",
          },
          to: {
            height: "0",
          },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [
    require("tailwindcss-animate"),
    plugin(({ addBase }) => addBase({ ":root": toneVars(LIGHT), ".dark": toneVars(DARK) })),
  ],
} satisfies Config;
