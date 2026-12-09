// Accounts desks in their own window: no portal sidebar, only the desk (docs/ACCOUNTS.md)
export default function AccountsWindowLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-background">{children}</div>;
}
