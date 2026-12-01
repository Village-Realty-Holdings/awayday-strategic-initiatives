import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { themeAttribute } from "@/lib/theme";
import { getThemePreference } from "@/lib/theme-data";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Link previews (Teams, Slack, Outlook) read these. The description
// deliberately carries no financial target into every pasted link.
const TITLE = "Awayday Strategic Initiatives";
const DESCRIPTION = "Awayday's strategic initiatives tracker and CIM risk register.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  applicationName: TITLE,
  openGraph: { title: TITLE, description: DESCRIPTION, siteName: TITLE, type: "website" },
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The theme is stamped on <html> before the first paint: the signed-in
  // account's saved choice, else the cookie. "system" leaves the attribute off
  // so the CSS media query follows the device. See src/lib/theme.ts.
  const preference = await getThemePreference();
  return (
    <html
      lang="en"
      data-theme={themeAttribute(preference)}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
