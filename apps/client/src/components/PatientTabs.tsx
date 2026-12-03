import { Fragment, useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";

import { FaSearch, FaTrashAlt } from "react-icons/fa";
import {
  deleteAppointment,
  getAppointments,
} from "../redux/actions/appointmentsActions";
import type { AppDispatch, RootState } from "../redux/store";
import type { AppointmentRecord } from "../redux/types/appointmentsTypes";
import {
  useActiveLiveCalls,
  useLiveBotTrackersByPayeeIds,
} from "../utils/useLiveBotTrackers";
import {
  isAppointmentLive,
  resolveAppointmentNumericId,
  resolveAppointmentPayeeId,
  resolveAppointmentRouteId,
  resolveAppointmentSavedAt,
} from "../utils/appointmentRecord";
import {
  DATE_BUCKET_LABEL,
  formatSavedAtDateOnly,
  getDateBucket,
  savedAtToMillis,
  type DateBucket,
} from "../utils/formatDbDate";
import {
  resolveAppointmentWorkflowStatus,
  workflowStatusBadgeClasses,
  workflowStatusDotClass,
  workflowStatusSortRank,
} from "../utils/appointmentWorkflowStatus";
import {
  ADMIN_TABLE_CARD,
  ADMIN_TABLE_HEAD_CELL,
  ADMIN_TABLE_HEAD_ROW,
  ADMIN_TABLE_SCROLL,
} from "../utils/adminTableLayout";
import { getVerificationForAppointment } from "../utils/verificationDisplay";

const SKELETON_ROW_COUNT = 8;

const SkeletonTable = () => (
  <div className={ADMIN_TABLE_CARD}>
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr className={ADMIN_TABLE_HEAD_ROW}>
            <th scope="col" className={ADMIN_TABLE_HEAD_CELL}>
              Patient
            </th>
            <th scope="col" className={ADMIN_TABLE_HEAD_CELL}>
              Provider
            </th>
            <th scope="col" className={ADMIN_TABLE_HEAD_CELL}>
              Office
            </th>
            <th
              scope="col"
              className={`${ADMIN_TABLE_HEAD_CELL} whitespace-nowrap`}
            >
              Date
            </th>
            <th
              scope="col"
              className={`${ADMIN_TABLE_HEAD_CELL} whitespace-nowrap`}
            >
              Status
            </th>
            <th
              scope="col"
              className={`${ADMIN_TABLE_HEAD_CELL} px-3 w-14 text-center`}
            >
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 animate-pulse">
          {Array.from({ length: SKELETON_ROW_COUNT }).map((_, idx) => (
            <tr key={idx} aria-hidden>
              <td className="px-4 py-3 align-middle max-w-[200px]">
                <div className="space-y-2">
                  <div className="h-4 bg-slate-200 rounded-md w-[min(100%,11rem)]" />
                  <div className="h-4 bg-slate-200 rounded-md w-[min(100%,8rem)]" />
                </div>
              </td>
              <td className="px-4 py-3 align-middle max-w-[180px]">
                <div className="space-y-2">
                  <div className="h-4 bg-slate-200 rounded-md w-[min(100%,10rem)]" />
                  <div className="h-4 bg-slate-200 rounded-md w-[min(100%,6.5rem)]" />
                </div>
              </td>
              <td className="px-4 py-3 align-middle max-w-[200px]">
                <div className="space-y-2">
                  <div className="h-4 bg-slate-200 rounded-md w-[min(100%,12rem)]" />
                  <div className="h-4 bg-slate-200 rounded-md w-[min(100%,7rem)]" />
                </div>
              </td>
              <td className="px-4 py-3 align-middle whitespace-nowrap">
                <div className="h-4 bg-slate-200 rounded-md w-[7.25rem]" />
              </td>
              <td className="px-4 py-3 align-middle whitespace-nowrap">
                <div className="inline-flex h-[1.625rem] min-w-[5.5rem] bg-slate-200 rounded-full" />
              </td>
              <td className="px-2 py-2 text-center align-middle w-14">
                <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-200 mx-auto" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
  </div>
);

type SortBy =
  | "date_desc"
  | "date_asc"
  | "patient_asc"
  | "provider_asc"
  | "status_asc";

export default function PatientTabs() {
  const navigate = useNavigate();
  const dispatch = useDispatch<AppDispatch>();

  const { appointments, loading: loadingAppointments } = useSelector(
    (state: RootState) => state.appointmentsState,
  );
  const { verifications, loading: loadingVerifications } = useSelector(
    (state: RootState) => state.verificationsState,
  );
  const isAdmin = useSelector(
    (state: RootState) => state.authState.user?.role === "ADMIN",
  );

  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("date_desc");

  const payeeIds = useMemo(
    () =>
      Array.from(
        new Set(
          appointments
            .map((a) => resolveAppointmentPayeeId(a))
            .filter((id): id is string => Boolean(id)),
        ),
      ),
    [appointments],
  );

  const { byPayee: liveTrackersByPayee, initialLoading: botTrackersInitialLoading } =
    useLiveBotTrackersByPayeeIds(payeeIds);
  const { calls: activeLiveCalls, initialLoading: activeCallsInitialLoading } =
    useActiveLiveCalls();

  const loading =
    loadingAppointments ||
    loadingVerifications ||
    botTrackersInitialLoading ||
    activeCallsInitialLoading;

  // useEffect(() => {
  //   if (!payeeIds.length) {
  //     setLiveTrackersByPayee({});
  //     return;
  //   }

  //   let cancelled = false;
  //   const fetchLogs = async () => {
  //     try {
  //       const pairs = await Promise.all(
  //         payeeIds.map(async (payeeId) => {
  //           const logs = await api.get<BotTrackerRecord[]>(
  //             `/bot-trackers/payee/${payeeId}`,
  //           );
  //           return [payeeId, logs] as const;
  //         }),
  //       );
  //       if (cancelled) return;
  //       const next: Record<string, BotTrackerRecord[]> = {};
  //       for (const [payeeId, logs] of pairs) next[payeeId] = logs;
  //       setLiveTrackersByPayee(next);
  //     } catch {
  //       // Keep UI resilient even if bot tracker endpoint fails.
  //     }
  //   };

  //   fetchLogs();
  //   const timer = window.setInterval(fetchLogs, 7000);
  //   return () => {
  //     cancelled = true;
  //     window.clearInterval(timer);
  //   };
  // }, [payeeIds]);

  const handleOpenDetails = (appt: AppointmentRecord) => {
    const routeId = resolveAppointmentRouteId(appt);
    if (!routeId) return;
    navigate(`/appointments/${routeId}`);
  };

  const handleDelete = (appointmentId: string) => {
    dispatch(deleteAppointment(appointmentId));
    dispatch(getAppointments());
  };

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch = (appt: AppointmentRecord) => {
      if (!q) return true;
      const patientName =
        `${appt.payee.firstName} ${appt.payee.lastName}`.toLowerCase();
      const providerName =
        `${appt.provider.firstName} ${appt.provider.lastName}`.toLowerCase();
      const officeHaystack = [
        appt.office.name,
        appt.office.city,
        appt.office.state,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return (
        patientName.includes(q) ||
        providerName.includes(q) ||
        officeHaystack.includes(q)
      );
    };

    const statusRank = (appt: AppointmentRecord) => {
      const payeeKey = resolveAppointmentPayeeId(appt) ?? appt.payeeId;
      const samePayeeCount = appointments.filter(
        (a) => (resolveAppointmentPayeeId(a) ?? a.payeeId) === payeeKey,
      ).length;
      const verification = getVerificationForAppointment(
        verifications,
        appt.id,
        payeeKey,
        samePayeeCount,
        resolveAppointmentNumericId(appt),
      );
      const live = isAppointmentLive(
        appt,
        activeLiveCalls,
        liveTrackersByPayee,
      );
      const trackers = payeeKey
        ? liveTrackersByPayee[payeeKey] ?? []
        : [];
      const workflowStatus = resolveAppointmentWorkflowStatus(
        live,
        verification,
        trackers,
      );
      return workflowStatusSortRank(workflowStatus);
    };

    const list = appointments.filter(matchesSearch);

    return [...list].sort((a, b) => {
      const liveA = isAppointmentLive(a, activeLiveCalls, liveTrackersByPayee);
      const liveB = isAppointmentLive(b, activeLiveCalls, liveTrackersByPayee);
      if (liveA !== liveB) return liveB ? 1 : -1;

      switch (sortBy) {
        case "date_desc":
          return (
            savedAtToMillis(resolveAppointmentSavedAt(b)) -
            savedAtToMillis(resolveAppointmentSavedAt(a))
          );
        case "date_asc":
          return (
            savedAtToMillis(resolveAppointmentSavedAt(a)) -
            savedAtToMillis(resolveAppointmentSavedAt(b))
          );
        case "patient_asc": {
          const na = `${a.payee.firstName} ${a.payee.lastName}`.toLowerCase();
          const nb = `${b.payee.firstName} ${b.payee.lastName}`.toLowerCase();
          const c = na.localeCompare(nb);
          if (c !== 0) return c;
          return (
            savedAtToMillis(resolveAppointmentSavedAt(b)) -
            savedAtToMillis(resolveAppointmentSavedAt(a))
          );
        }
        case "provider_asc": {
          const na =
            `${a.provider.firstName} ${a.provider.lastName}`.toLowerCase();
          const nb =
            `${b.provider.firstName} ${b.provider.lastName}`.toLowerCase();
          const c = na.localeCompare(nb);
          if (c !== 0) return c;
          return (
            savedAtToMillis(resolveAppointmentSavedAt(b)) -
            savedAtToMillis(resolveAppointmentSavedAt(a))
          );
        }
        case "status_asc": {
          const ra = statusRank(a);
          const rb = statusRank(b);
          if (ra !== rb) return ra - rb;
          return (
            savedAtToMillis(resolveAppointmentSavedAt(b)) -
            savedAtToMillis(resolveAppointmentSavedAt(a))
          );
        }
        default:
          return 0;
      }
    });
  }, [
    appointments,
    verifications,
    liveTrackersByPayee,
    activeLiveCalls,
    searchQuery,
    sortBy,
  ]);

  // When sorting by date, split the list into Today / Last week / Earlier sections
  // (order within each section follows the chosen sort direction).
  const groupedAppointments = useMemo(() => {
    const isDateSort = sortBy === "date_desc" || sortBy === "date_asc";
    if (!isDateSort) {
      return [
        { key: "all", label: null as string | null, items: filteredAppointments },
      ];
    }
    const now = new Date();
    const buckets: Record<DateBucket, AppointmentRecord[]> = {
      today: [],
      lastWeek: [],
      earlier: [],
    };
    for (const appt of filteredAppointments) {
      buckets[getDateBucket(resolveAppointmentSavedAt(appt), now)].push(appt);
    }
    const order: DateBucket[] =
      sortBy === "date_desc"
        ? ["today", "lastWeek", "earlier"]
        : ["earlier", "lastWeek", "today"];
    return order
      .filter((key) => buckets[key].length > 0)
      .map((key) => ({
        key,
        label: DATE_BUCKET_LABEL[key] as string | null,
        items: buckets[key],
      }));
  }, [filteredAppointments, sortBy]);

  return (
    <div className="flex flex-col relative flex-1 min-h-0 overflow-hidden">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 mb-1">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold text-slate-800 tracking-tight">
            Appointments
          </h2>
          {activeLiveCalls.length > 0 ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200"
            >
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500" />
              </span>
              {activeLiveCalls.length} live call
              {activeLiveCalls.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
        {!loading && appointments.length > 0 ? (
          <div className="flex flex-wrap items-center justify-end gap-2 w-full sm:w-auto sm:ml-auto">
            <label htmlFor="appointments-search" className="sr-only">
              Search appointments
            </label>
            <div className="relative flex-1 min-w-[180px] max-w-xs sm:flex-initial sm:min-w-[220px]">
              <FaSearch
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400"
                aria-hidden
              />
              
              <input
                id="appointments-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search patient, provider, office…"
                autoComplete="off"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 shadow-sm focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-200"
              />
            </div>

            <label htmlFor="appointments-sort" className="sr-only">
              Sort appointments by
            </label>

            <select
              id="appointments-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="h-9 min-w-[160px] rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-sm focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-200"
            >
              <option value="date_desc">Date (newest first)</option>
              <option value="date_asc">Date (oldest first)</option>
              <option value="patient_asc">Patient (A–Z)</option>
              <option value="provider_asc">Provider (A–Z)</option>
              <option value="status_asc">Status (scheduled first)</option>
            </select>
          </div>
        ) : null}
      </div>
      <div className="shrink-0 h-px bg-slate-200 my-4" role="presentation" />
      <div className={ADMIN_TABLE_SCROLL}>
        {loading ? (
          <SkeletonTable />
        ) : appointments.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-4 rounded-xl bg-slate-50 border border-slate-100">
            <p className="text-slate-500 text-center text-sm">
              No appointments yet.
            </p>
            <p className="text-slate-400 text-center text-xs mt-1">
              New appointments will appear here.
            </p>
          </div>
        ) : filteredAppointments.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-4 rounded-xl bg-slate-50 border border-slate-100">
            <p className="text-slate-500 text-center text-sm">
              No appointments match your search.
            </p>
            <p className="text-slate-400 text-center text-xs mt-1">
              Try a different search term.
            </p>
          </div>
        ) : (
          <div className={ADMIN_TABLE_CARD}>
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className={ADMIN_TABLE_HEAD_ROW}>
                    <th scope="col" className={ADMIN_TABLE_HEAD_CELL}>
                      Patient
                    </th>
                    <th scope="col" className={ADMIN_TABLE_HEAD_CELL}>
                      Provider
                    </th>
                    <th scope="col" className={ADMIN_TABLE_HEAD_CELL}>
                      Office
                    </th>
                    <th
                      scope="col"
                      className={`${ADMIN_TABLE_HEAD_CELL} whitespace-nowrap`}
                    >
                      Date
                    </th>
                    <th
                      scope="col"
                      className={`${ADMIN_TABLE_HEAD_CELL} whitespace-nowrap`}
                    >
                      Status
                    </th>
                    <th
                      scope="col"
                      className={`${ADMIN_TABLE_HEAD_CELL} px-3 w-14 text-center`}
                    >
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {groupedAppointments.map((group) => (
                  <Fragment key={group.key}>
                  {group.label ? (
                    <tr className="bg-slate-50">
                      <th
                        scope="colgroup"
                        colSpan={6}
                        className="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wider text-slate-500"
                      >
                        {group.label}
                        <span className="ml-2 font-normal normal-case tracking-normal text-slate-400">
                          ({group.items.length})
                        </span>
                      </th>
                    </tr>
                  ) : null}
                  {group.items.map((appt: AppointmentRecord) => {
                    const payeeKey =
                      resolveAppointmentPayeeId(appt) ?? appt.payeeId;
                    const samePayeeCount = appointments.filter(
                      (a) =>
                        (resolveAppointmentPayeeId(a) ?? a.payeeId) ===
                        payeeKey,
                    ).length;
                    const verification = getVerificationForAppointment(
                      verifications,
                      appt.id,
                      payeeKey,
                      samePayeeCount,
                      resolveAppointmentNumericId(appt),
                    );
                    const isCallInProgress = isAppointmentLive(
                      appt,
                      activeLiveCalls,
                      liveTrackersByPayee,
                    );
                    const payeeTrackers = payeeKey
                      ? liveTrackersByPayee[payeeKey] ?? []
                      : [];
                    const workflowStatus = resolveAppointmentWorkflowStatus(
                      isCallInProgress,
                      verification,
                      payeeTrackers,
                    );
                    const patientName = `${appt.payee.firstName} ${appt.payee.lastName}`;
                    const providerName = `${appt.provider.firstName} ${appt.provider.lastName}`;
                    const officeLine = [appt.office.name, appt.office.city]
                      .filter(Boolean)
                      .join(", ");
                    const dateStr = formatSavedAtDateOnly(
                      resolveAppointmentSavedAt(appt),
                    );
                    return (
                      <tr
                        key={appt.id}
                        role="link"
                        tabIndex={0}
                        onClick={() => handleOpenDetails(appt)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleOpenDetails(appt);
                          }
                        }}
                        className={`cursor-pointer transition-colors ${
                          isCallInProgress
                            ? "bg-amber-50/60 hover:bg-amber-50 ring-1 ring-inset ring-amber-200/80"
                            : "hover:bg-slate-50/80"
                        }`}
                      >
                        <td className="px-4 py-3 font-medium text-slate-800 max-w-[200px]">
                          <span className="line-clamp-2">{patientName}</span>
                          {isCallInProgress ? (
                            <span className="mt-1 block text-xs font-medium text-amber-700">
                              Live — open to watch call activity
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-slate-600 max-w-[180px]">
                          <span className="line-clamp-2">{providerName}</span>
                        </td>
                        <td className="px-4 py-3 text-slate-600 max-w-[200px]">
                          <span className="line-clamp-2">{officeLine}</span>
                        </td>
                        <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                          {dateStr}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full ${workflowStatusBadgeClasses(workflowStatus)}`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                workflowStatus === "In progress"
                                  ? "bg-amber-500 animate-pulse"
                                  : workflowStatusDotClass(workflowStatus)
                              }`}
                            />
                            {workflowStatus}
                          </span>
                        </td>
                        <td className="px-2 py-2 text-center">
                          {isAdmin && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (
                                window.confirm(
                                  "Are you sure you want to delete this appointment?",
                                )
                              ) {
                                handleDelete(appt.id);
                              }
                            }}
                            className="inline-flex p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors focus:outline-none focus:ring-2 focus:ring-red-200"
                            aria-label="Delete appointment"
                          >
                            <FaTrashAlt className="w-4 h-4" />
                          </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  </Fragment>
                  ))}
                </tbody>
              </table>
          </div>
        )}
      </div>
    </div>
  );
}
