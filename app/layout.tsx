import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Twiggy Genie",
  description: "Order food by chatting with Genie, or from any MCP-capable AI assistant.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <a href="/" className="brand">
            <span className="logo">T</span> Twiggy <span className="muted">Genie</span>
          </a>
          <nav>
            <a href="/genie">Chat</a>
            <a href="/profile">Profile</a>
            <a href="/connect">Connect an AI assistant</a>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
