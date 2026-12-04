import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Notes",
  description: "Notes kept between visits",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
