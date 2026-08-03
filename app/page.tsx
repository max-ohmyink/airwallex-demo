import Link from "next/link";

export default function HomePage() {
  return (
    <main
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        minHeight: "100vh",
        gap: "1rem",
        textAlign: "center",
        padding: "2rem",
      }}
    >
      <h1>Airwallex Embedded Checkout Demo</h1>
      <Link
        href="/checkout"
        style={{
          background: "var(--color-primary)",
          color: "white",
          padding: "0.75rem 1.5rem",
          borderRadius: "var(--radius)",
          textDecoration: "none",
          fontWeight: 600,
        }}
      >
        Go to demo shop
      </Link>
    </main>
  );
}
