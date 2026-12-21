import { Link } from 'react-router-dom';
import { Card, buttonClasses } from '../components/ui';

export default function NoPermissionPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page px-4 py-10">
      <Card className="w-full max-w-md p-8 text-center">
        <p className="text-display text-ink-400">403</p>
        <h1 className="mt-1 text-page-title text-ink-900">Permission Required</h1>
        <p className="mt-2 text-body-sm text-ink-500">
          Your account does not have access to this page.
        </p>
        <Link to="/dashboard" className={buttonClasses('primary', 'md', 'mt-6')}>
          Return to dashboard
        </Link>
      </Card>
    </div>
  );
}
