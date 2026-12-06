const jwtService = require("../services/jwtService");
const { isSessionValid } = require("../services/sessionService");
const logger = require("../utils/logger");

/**
 * CEO: the same access as Admin and HR, without a dashboard of its own.
 * On a route open to admin the CEO acts as admin, otherwise on a route open
 * to HR as hr — so every role check further down (services, project access,
 * …) treats the CEO exactly like that role. Routes open to every logged-in
 * user keep the real role.
 */
function effectiveRole(role, allowedRoles) {
  if (role !== "ceo" || !Array.isArray(allowedRoles) || !allowedRoles.length) {
    return role;
  }

  if (allowedRoles.includes("admin")) return "admin";
  if (allowedRoles.includes("hr")) return "hr";
  return role;
}

function authenticate(allowedRoles) {
  return async function (req, res, next) {
    try {
      const token = req.cookies.access_token;
      if (!token) {
        return res.status(401).json({
          success: false,
          message: "Not authenticated",
        });
      }

      const decoded = jwtService.verifyJwt(token);

      if (!decoded) {
        return res.status(401).json({
          success: false,
          message: "Invalid or expired token",
        });
      }

      // Deactivated user, or password changed by HR/Admin since this login
      if (!(await isSessionValid(decoded))) {
        res.clearCookie("access_token", {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
        });
        return res.status(401).json({
          success: false,
          message: "Your session has ended. Please log in again.",
        });
      }

      // Role authorization (decoded.role stays the real one; CEO → see above)
      req.user = { ...decoded, role: effectiveRole(decoded.role, allowedRoles) };

      if (
        Array.isArray(allowedRoles) &&
        allowedRoles.length > 0 &&
        !allowedRoles.includes(req.user.role)
      ) {
        logger.warn("User does not have required role", {
          userId: decoded.userId,
          role: decoded.role,
          allowedRoles,
        });

        return res.status(403).json({
          success: false,
          message: "You do not have permission to access this resource",
        });
      }

      logger.info("User authenticated successfully", {
        userId: decoded.userId,
        companyId: decoded.companyId,
        role: decoded.role,
      });
      next();
    } catch (error) {
      logger.error("Authentication middleware failed", {
        error: error.message,
        stack: error.stack,
      });

      return res.status(401).json({
        success: false,
        message: "Authentication failed",
      });
    }
  };
}

module.exports = authenticate;
