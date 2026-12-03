import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";

import { getAppointments } from "../redux/actions/appointmentsActions";
import { getVerifications } from "../redux/actions/verificationActions";

import AdminInsuranceTable from "../components/AdminInsuranceTable";
import AdminAgentsTable from "../components/AdminAgentsTable";
import AdminAccountsTable from "../components/AdminAccountsTable";
import Container from "../components/Container";
import Navbar from "../components/Navbar";
import PatientTabs from "../components/PatientTabs";
import type { AppDispatch, RootState } from "../redux/store";
import { usePolling } from "../utils/usePolling";

const APPOINTMENTS_POLL_MS = 3000;

type AdminTab = "appointments" | "verifications" | "agents" | "accounts";

export default function Dashboard() {
  const dispatch = useDispatch<AppDispatch>();

  const { user } = useSelector((state: RootState) => state.authState);

  const { verifications: verificationData, loading: verificationLoading } =
    useSelector((state: RootState) => state.verificationsState);

  const { appointments } = useSelector(
    (state: RootState) => state.appointmentsState,
  );

  // Admin section tab
  const [activeTab, setActiveTab] = useState<AdminTab>("appointments");

  useEffect(() => {
    dispatch(getVerifications());
    dispatch(getAppointments());
  }, [dispatch]);

  // Keep appointments + verification statuses live (new calls, status changes)
  // without requiring a refresh or switching tabs. Agents tab polls itself.
  usePolling(
    () =>
      Promise.all([
        dispatch(getAppointments({ silent: true })),
        dispatch(getVerifications({ silent: true })),
      ]),
    APPOINTMENTS_POLL_MS,
    activeTab === "appointments" || activeTab === "verifications",
  );

  const isAdmin = user?.role === "ADMIN";

  return (
    <div className="Dashboard flex h-screen flex-col overflow-hidden bg-slate-50/50 pt-5">
      <Navbar />

      <div className="section-wrapper mt-6 flex min-h-0 flex-1 flex-col">
        {/* Dashboard Header */}
        <div className="flex shrink-0 items-center justify-between px-2 sm:px-4">
          <h1 className="text-2xl font-semibold tracking-widest text-blue-600">
            Dashboard
          </h1>
        </div>

        <Container
          className="
            mt-5
            flex
            min-h-0
            flex-1
            flex-col
            pb-12
          "
        >
          <section className="flex min-h-0 flex-1 flex-col">
              {/* ========================================= */}
              {/* APPOINTMENTS / VERIFICATIONS TABS         */}
              {/* ========================================= */}

              <div className="border-b border-slate-200">
                <div className="flex items-center gap-8 px-2">
                  {/* Appointments Tab */}
                  <button
                    type="button"
                    onClick={() => setActiveTab("appointments")}
                    className={`border-b-2 px-1 pb-3 text-sm font-semibold transition ${
                      activeTab === "appointments"
                        ? "border-blue-600 text-blue-600"
                        : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700"
                    }`}
                  >
                    Appointments
                  </button>

                  {/* Verifications Tab */}
                  <button
                    type="button"
                    onClick={() => setActiveTab("verifications")}
                    className={`border-b-2 px-1 pb-3 text-sm font-semibold transition ${
                      activeTab === "verifications"
                        ? "border-blue-600 text-blue-600"
                        : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700"
                    }`}
                  >
                    Verifications
                  </button>

                  {isAdmin ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab("agents")}
                    className={`border-b-2 px-1 pb-3 text-sm font-semibold transition ${
                      activeTab === "agents"
                        ? "border-blue-600 text-blue-600"
                        : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700"
                    }`}
                  >
                    Agents
                  </button>
                  ) : null}

                  {isAdmin ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab("accounts")}
                    className={`border-b-2 px-1 pb-3 text-sm font-semibold transition ${
                      activeTab === "accounts"
                        ? "border-blue-600 text-blue-600"
                        : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700"
                    }`}
                  >
                    Accounts
                  </button>
                  ) : null}
                </div>
              </div>

              {/* ========================================= */}
              {/* APPOINTMENTS TAB                          */}
              {/* ========================================= */}

              {activeTab === "appointments" && (
                <div className="mt-5 flex min-h-0 flex-1 flex-col">
                  <PatientTabs />
                </div>
              )}

              {/* ========================================= */}
              {/* VERIFICATIONS TAB                         */}
              {/* ========================================= */}

              {activeTab === "verifications" && (
                <div className="mt-5 flex min-h-0 flex-1 flex-col">
                  {/* Verification Table */}
                  <AdminInsuranceTable
                    records={verificationData}
                    appointments={appointments}
                    loading={verificationLoading}
                  />
                </div>
              )}

              {isAdmin && activeTab === "agents" && (
                <div className="mt-5 flex min-h-0 flex-1 flex-col">
                  <AdminAgentsTable />
                </div>
              )}

              {isAdmin && activeTab === "accounts" && (
                <div className="mt-5 flex min-h-0 flex-1 flex-col">
                  <AdminAccountsTable />
                </div>
              )}
            </section>
        </Container>
      </div>
    </div>
  );
}
