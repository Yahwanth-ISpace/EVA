import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";

import { changePassword, logout } from "../redux/actions/authActions";
import type { RootState } from "../redux/store";
import { useAppDispatch } from "../utils/hooks";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordPolicyError,
} from "../utils/passwordPolicy";

import Logo from "../assets/logo1.png";
import RightCoverBg from "../assets/reception.png";

export default function ChangePassword() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { user, loading } = useSelector((state: RootState) => state.authState);
  const required = user?.passwordChangeRequired === true;
  const expired = user?.passwordChangeReason === "expired";

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const policyError = passwordPolicyError(newPassword, {
      email: user?.email,
      firstName: user?.firstName,
      lastName: user?.lastName,
    });
    if (policyError) {
      setError(policyError);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match");
      return;
    }
    if (newPassword === currentPassword) {
      setError("Choose a password you have not used before");
      return;
    }
    setError("");
    try {
      await dispatch(changePassword(currentPassword, newPassword));
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change password");
    }
  };

  const handleLogout = () => {
    dispatch(logout());
    navigate("/login");
  };

  return (
    <div className="w-screen h-screen flex font-sans p-5 text-gray-900 bg-[#e4e7eeeb]">
      <div className="w-full md:w-[40%] flex items-center justify-center px-6">
        <div className="w-full max-w-md bg-white p-10 rounded-3xl shadow-2xl space-y-6">
          <div className="text-center">
            <h2 className="text-3xl font-bold font-mono text-gray-900">
              {required ? "Change your password" : "Update password"}
            </h2>
            <p className="text-sm text-gray-500 mt-1 font-medium">
              {expired
                ? "Your password has expired. Choose a new password to continue."
                : required
                  ? "You must set a new password before using EVA."
                  : "Enter your current password and a new password."}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label
                htmlFor="currentPassword"
                className="block text-sm font-medium mb-1"
              >
                Current password
              </label>
              <input
                id="currentPassword"
                type={showPassword ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500 text-gray-900"
                required
                autoComplete="current-password"
              />
            </div>

            <div>
              <label
                htmlFor="newPassword"
                className="block text-sm font-medium mb-1"
              >
                New password
              </label>
              <input
                id="newPassword"
                type={showPassword ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500 text-gray-900"
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                required
                autoComplete="new-password"
              />
              <p className="text-xs text-gray-500 mt-1">
                12 to 72 characters with uppercase, lowercase, a number, and a
                special character. Do not use your name, email, or a recent
                password.
              </p>
            </div>

            <div>
              <label
                htmlFor="confirmPassword"
                className="block text-sm font-medium mb-1"
              >
                Confirm new password
              </label>
              <div className="relative">
                <input
                  id="confirmPassword"
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-4 py-3 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500 text-gray-900"
                  minLength={PASSWORD_MIN_LENGTH}
                  maxLength={PASSWORD_MAX_LENGTH}
                  required
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-3 text-indigo-600 text-sm font-semibold hover:underline"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </div>

            {error && (
              <p className="text-center text-red-600 text-sm font-semibold">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white py-3 rounded-md font-semibold transition shadow-md hover:shadow-lg disabled:opacity-60"
            >
              {loading ? "Saving..." : "Save password"}
            </button>
          </form>

          <div className="flex items-center justify-between text-sm">
            {!required && (
              <button
                type="button"
                onClick={() => navigate("/dashboard")}
                className="text-indigo-600 hover:underline"
              >
                Back to dashboard
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="text-gray-600 hover:underline ml-auto"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>

      <div
        className="hidden md:flex w-[60%] relative overflow-hidden flex-col justify-between p-12 rounded-[3rem] text-white shadow-lg bg-cover bg-center"
        style={{ backgroundImage: `url(${RightCoverBg})` }}
      >
        <div className="absolute inset-0 bg-gradient-to-br from-[#4f46e5]/80 to-[#1e1b4b]/80 z-0" />
        <div className="relative z-10 flex flex-col justify-between h-full">
          <div className="rightCoverImage">
            <p className="uppercase text-sm font-semibold">
              <img src={Logo} alt="logo" className="w-20 h-20" />
            </p>
          </div>
          <div className="mb-12">
            <h1 className="text-5xl font-serif font-semibold leading-tight mb-4 drop-shadow-md">
              AI Insurance Verifications <br /> Reinvented
            </h1>
            <p className="text-base max-w-sm leading-relaxed text-white/90 drop-shadow-sm">
              Automate insurance verification, manage patient workflows, and
              streamline support with our advanced AI-powered platform.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
