import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Edit3360 Studio — Embroidery Digitizing & Vector Editor",
  description: "2D Vector Editor with Clipper2, SVG/PNG Auto-Trace, Stitch Digitizing & .DST/.PES Export",
  icons: {
    icon: "/logo.png",
    shortcut: "/logo.png",
    apple: "/logo.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body className="antialiased selection:bg-blue-500 selection:text-white">
        {children}
      </body>
    </html>
  );
}
