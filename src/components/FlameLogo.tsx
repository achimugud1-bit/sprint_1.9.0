export default function FlameLogo({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <path
        d="M16 2c2.5 4.5 1 7-1 9.5C12.5 14.5 11 17 11 20a5 5 0 0 0 10 0c0-2-1-3.5-1-5 3 2 5 5 5 9a9 9 0 1 1-18 0C7 13 13 9 16 2z"
        fill="var(--flame)"
      />
      <path d="M16 14c1.5 2.5 3 4 3 7a3 3 0 1 1-6 0c0-2 1.5-4 3-7z" fill="var(--amber)" />
    </svg>
  );
}
