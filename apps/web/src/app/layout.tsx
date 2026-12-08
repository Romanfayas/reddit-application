import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { TopBar } from "@/components/TopBar";

export const metadata: Metadata = {
  title: "Reddit Intel",
  description: "Company sentiment and feedback intelligence from Reddit posts and comments",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <TopBar />
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}
