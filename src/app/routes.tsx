import { createBrowserRouter } from "react-router";
import { LandingPage } from "./components/landing-page";
import { ScrollManager } from "./components/scroll-manager";

export const router = createBrowserRouter([
  {
    element: <ScrollManager />,
    children: [
      {
        path: "/",
        element: <LandingPage />,
      },
      {
        path: "/terms",
        lazy: async () => {
          const { TermsOfUse } = await import("./components/terms-of-use");
          return { Component: TermsOfUse };
        },
      },
      {
        path: "/privacy",
        lazy: async () => {
          const { PrivacyPolicy } = await import("./components/privacy-policy");
          return { Component: PrivacyPolicy };
        },
      },
      {
        path: "/refund-policy",
        lazy: async () => {
          const { RefundPolicy } = await import("./components/refund-policy");
          return { Component: RefundPolicy };
        },
      },
      {
        path: "/contact",
        lazy: async () => {
          const { ContactUs } = await import("./components/contact-us");
          return { Component: ContactUs };
        },
      },
      {
        path: "/report",
        lazy: async () => {
          const { ReportPage } = await import("./components/report-page");
          return { Component: ReportPage };
        },
      },
      {
        path: "/paypal/success",
        lazy: async () => {
          const { PayPalSuccess } = await import("./components/paypal-success");
          return { Component: PayPalSuccess };
        },
      },
      {
        path: "/paypal/cancel",
        lazy: async () => {
          const { PayPalCancel } = await import("./components/paypal-cancel");
          return { Component: PayPalCancel };
        },
      },
      {
        path: "/dashboard",
        lazy: async () => {
          const [{ DashboardLayout }, { ProtectedRoute }] = await Promise.all([
            import("./components/dashboard/dashboard-layout"),
            import("./components/protected-route"),
          ]);
          function ProtectedDashboard() {
            return (
              <ProtectedRoute>
                <DashboardLayout />
              </ProtectedRoute>
            );
          }
          return { Component: ProtectedDashboard };
        },
        children: [
          {
            index: true,
            lazy: async () => {
              const { Overview } = await import("./components/dashboard/overview");
              return { Component: Overview };
            },
          },
          {
            path: "reports",
            lazy: async () => {
              const { MyWebsites } = await import("./components/dashboard/my-websites");
              return { Component: MyWebsites };
            },
          },
          {
            path: "reports/compare",
            lazy: async () => {
              const { ReportComparisonPage } = await import("./components/dashboard/report-comparison-page");
              return { Component: ReportComparisonPage };
            },
          },
          {
            path: "credits",
            lazy: async () => {
              const { CreditsBilling } = await import("./components/dashboard/credits-billing");
              return { Component: CreditsBilling };
            },
          },
          {
            path: "settings",
            lazy: async () => {
              const { ProfileSettings } = await import("./components/dashboard/profile-settings");
              return { Component: ProfileSettings };
            },
          },
          {
            path: "integrations",
            lazy: async () => {
              const { Integrations } = await import("./components/dashboard/integrations");
              return { Component: Integrations };
            },
          },
        ],
      },
    ],
  },
]);
