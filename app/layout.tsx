import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Airwallex Embedded Checkout Demo",
  description: "Sandbox demo of Airwallex.js Card Element, no redirects.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
