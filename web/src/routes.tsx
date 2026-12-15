import { createBrowserRouter } from 'react-router';
import { Groups } from './admin/Groups.tsx';
import { HostSettings } from './admin/HostSettings.tsx';
import { Hosts } from './admin/Hosts.tsx';
import { Journal } from './admin/Journal.tsx';
import { System } from './admin/System.tsx';
import { Users } from './admin/Users.tsx';
import { Invite } from './auth/Invite.tsx';
import { Login } from './auth/Login.tsx';
import { RequireAdmin, RequireAuth } from './auth/me.tsx';
import { Forgot, Reset } from './auth/PasswordReset.tsx';
import { GraphPage } from './graph/GraphPage.tsx';
import { Home } from './home/Home.tsx';
import { HostPage } from './host/HostPage.tsx';
import { Profile } from './me/Profile.tsx';
import { Layout } from './ui/Layout.tsx';
import { NotFound } from './ui/NotFound.tsx';
import { UserMenu } from './ui/UserMenu.tsx';

export const router = createBrowserRouter([
  { path: '/login', element: <Login /> },
  { path: '/invite', element: <Invite /> },
  { path: '/forgot', element: <Forgot /> },
  { path: '/reset', element: <Reset /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <Layout menu={<UserMenu />} />,
        children: [
          { path: '/', element: <Home /> },
          { path: '/profile', element: <Profile /> },
          { path: '/hosts/:id', element: <HostPage /> },
          { path: '/hosts/:id/graphs/:key', element: <GraphPage /> },
          {
            element: <RequireAdmin />,
            children: [
              { path: '/admin/hosts', element: <Hosts /> },
              { path: '/admin/users', element: <Users /> },
              { path: '/admin/groups', element: <Groups /> },
              { path: '/admin/system', element: <System /> },
              { path: '/admin/journal', element: <Journal /> },
              { path: '/hosts/:id/settings', element: <HostSettings /> },
            ],
          },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);
