const paths = {
  add: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  chevron: 'm6 9 6 6 6-6',
  calendar: 'M8 3v4m8-4v4M4 10h16M4 5h16v16H4z',
  sort: 'M4 6h9M4 11h7M4 16h5m8-10v12m-4-4 4 4 4-4',
  bell: 'M9 19a3 3 0 0 0 6 0M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z',
  diagnostics: 'M4 5h16v14H4zM7 9l3 3-3 3m6 0h4',
  refresh: 'M20 5v5h-5m5 0A8 8 0 0 0 5 8m-1 6a8 8 0 0 0 15 2',
  delete: 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5',
};

export function UiIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
