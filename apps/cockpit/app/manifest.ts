import type { MetadataRoute } from "next";

/**
 * PWA manifest (design doc §7-P1). Icons match the canonical brand assets
 * (see app/favicon.ico, app/icon.png, app/apple-icon.png).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Cockpit",
    short_name: "Cockpit",
    description: "Chytr Cockpit — swipe deck for pending decisions",
    start_url: "/home",
    display: "standalone",
    background_color: "#0e1412",
    theme_color: "#0e1412",
    icons: [
      {
        src: "/icon.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}