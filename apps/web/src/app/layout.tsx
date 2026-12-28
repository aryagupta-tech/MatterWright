import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { fontVariables } from "../lib/fonts";
import "./globals.css";

export const metadata: Metadata = {
  icons: { icon: { url: "/matterwright.svg", type: "image/svg+xml", sizes: "any" } },
  title: { default: "MatterWright", template: "%s · MatterWright" },
  description: "Describe a device in your own language and get a checked circuit, case and firmware you can build.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#e9eef1" }, { media: "(prefers-color-scheme: dark)", color: "#0c1f30" }] };

// Runs before paint so a chosen theme never flashes.
const theme = `try{var t=localStorage.getItem("mw-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" className={fontVariables} suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: theme }} />
        <a className="skip" href="#main">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
