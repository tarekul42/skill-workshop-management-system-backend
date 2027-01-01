import { StatusCodes } from "http-status-codes";
import { Types } from "mongoose";
import AppError from "../../errorHelpers/AppError.js";
import auditLogger from "../../utils/auditLogger.js";
import logger from "../../utils/logger.js";
import { normalizePagination } from "../../utils/pagination.js";
import QueryBuilder from "../../utils/queryBuilder.js";
import { sendEmailDirect } from "../../utils/sendEmailDirect.js";
import { AuditAction } from "../audit/audit.interface.js";
import { ISSLCommerz } from "../sslCommerz/sslCommerz.interface.js";
import SSLService from "../sslCommerz/sslCommerz.service.js";
import { isAdminRole, UserRole } from "../user/user.interface.js";
import { WorkShop } from "../workshop/workshop.model.js";
import {
  ENROLLMENT_STATUS,
  IEnrollment,
  IEnrollmentPopulated,
} from "./enrollment.interface.js";
import Enrollment from "./enrollment.model.js";
import EnrollmentRepository from "./enrollment.repository.js";

const createEnrollment = async (
  payload: Partial<IEnrollment>,
  userId: string,
) => {
  if (!payload.workshop) {
    throw new AppError(StatusCodes.BAD_REQUEST, "Workshop ID is required.");
  }

  if (typeof payload.workshop !== "string") {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      "Workshop ID must be a string.",
    );
  }

  const workshopId = String(payload.workshop);

  const workshop = await WorkShop.findById(workshopId).select("maxSeats");
  if (!workshop) {
    throw new AppError(StatusCodes.NOT_FOUND, "Workshop not found.");
  }

  // Atomic seat reservation outside the transaction.
  // findOneAndUpdate with $lt guard handles concurrent requests correctly.
  let seatReserved = false;
  if (workshop.maxSeats != null) {
    seatReserved = await EnrollmentRepository.reserveSeat(
      workshopId,
      workshop.maxSeats,
    );
    if (!seatReserved) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "This workshop is fully booked. No seats available.",
      );
    }
  }

  const releaseSeat = async () => {
    if (seatReserved) {
      await WorkShop.findByIdAndUpdate(workshopId, {
        $inc: { currentEnrollments: -1 },
      });
      seatReserved = false;
    }
  };

  const session = await EnrollmentRepository.startTransaction();

  try {
    const result = await EnrollmentRepository.createEnrollmentWithPayment(
      payload,
      userId,
      session,
    );

    await session.commitTransaction();
    session.endSession();

    let paymentUrl: string | null = null;

    if (!result.isFree) {
      const sslPayload: ISSLCommerz = {
        address: result.userInfo.address,
        email: result.userInfo.email,
        phoneNumber: result.userInfo.phoneNumber,
        name: result.userInfo.name,
        amount: result.amount,
        transactionId: result.transactionId,
      };

      const sslPayment = await SSLService.sslPaymentInit(sslPayload);
      paymentUrl = sslPayment.GatewayPageURL;
    }

    await auditLogger({
      action: AuditAction.CREATE,
      collectionName: "Enrollment",
      documentId: result.enrollmentId,
      performedBy: userId,
    });

    try {
      const populated = result.enrollment as unknown as {
        user: { name: string; email: string };
        workshop: { title: string };
      };
      if (populated?.user?.email) {
        await sendEmailDirect({
          to: populated.user.email,
          subject: "Enrollment Confirmation",
          templateName: "bookingConfirmation",
          templateData: {
            userName: populated.user.name,
            workshopTitle: populated.workshop?.title ?? "Workshop",
            status: result.isFree ? "confirmed" : "pending",
          },
        });
      }
    } catch (emailErr) {
      logger.error({
        msg: "Failed to send enrollment confirmation email",
        enrollmentId: result.enrollmentId,
        err: emailErr,
      });
    }

    return {
      paymentUrl,
      enrollment: result.enrollment,
    };
  } catch (err) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    session.endSession();
    await releaseSeat();
    throw err;
  }
};

const getUserEnrollments = async (
  userId: string,
  query: Record<string, string> = {},
) => {
  // Previously unbounded. Now capped at 100 (newest first) with optional
  // ?page=&limit= for clients that need older enrollments. Response shape
  // is unchanged: still a plain array, so existing frontend calls without
  // query params keep working.
  const { limit, skip } = normalizePagination(query.page, query.limit, 100);

  const enrollment = await Enrollment.find({ user: userId })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .populate("user", "name email phone")
    .populate("workshop", "title price images location startDate")
    .populate("payment", "status amount transactionId")
    .lean();

  return enrollment;
};

const getSingleEnrollment = async (
  enrollmentId: string,
  userId: string,
  userRole: string,
) => {
  const enrollment = await Enrollment.findOne({
    _id: { $eq: new Types.ObjectId(enrollmentId) },
  })
    .populate("user", "name email phone address")
    .populate("workshop", "title price images location startDate endDate")
    .populate("payment", "status amount transactionId invoiceUrl");

  if (!enrollment) {
    throw new AppError(StatusCodes.NOT_FOUND, "Enrollment not found");
  }

  const populatedEnrollment = enrollment as unknown as IEnrollmentPopulated;

  const isOwner =
    populatedEnrollment.user && String(populatedEnrollment.user._id) === userId;
  const isAdmin = isAdminRole(userRole);

  if (!isOwner && !isAdmin) {
    throw new AppError(
      StatusCodes.FORBIDDEN,
      "You are not authorized to view this enrollment",
    );
  }

  return populatedEnrollment;
};

const getAllEnrollments = async (
  query: Record<string, string>,
  userId: string,
  userRole: string,
) => {
  // INSTRUCTORs should only see enrollments for their own workshops
  let filter: Record<string, unknown> = {};
  if (userRole === UserRole.INSTRUCTOR) {
    const instructorWorkshops = await WorkShop.find({
      createdBy: userId,
    }).select("_id");
    const workshopIds = instructorWorkshops.map((w) => w._id);
    filter = { workshop: { $in: workshopIds } };
  }

  const baseQuery = Enrollment.find(filter);
  const queryBuilder = new QueryBuilder(baseQuery, query);

  const enrollmentsData = queryBuilder
    .filter(["status", "workshop"])
    .sort()
    .fields()
    .paginate()
    .lean();

  const [data, meta] = await Promise.all([
    enrollmentsData
      .build()
      .populate("user", "name email phone")
      .populate("workshop", "title price images location")
      .populate("payment", "status amount transactionId"),
    queryBuilder.getMeta(),
  ]);

  return {
    data,
    meta,
  };
};

const updateEnrollmentStatus = async (
  enrollmentId: string,
  status: ENROLLMENT_STATUS,
  userId: string,
  userRole: string,
) => {
  if (!isAdminRole(userRole)) {
    throw new AppError(
      StatusCodes.FORBIDDEN,
      "Only admins can update enrollment status",
    );
  }
  const allowedStatuses = Object.values(ENROLLMENT_STATUS);
  if (!allowedStatuses.includes(status)) {
    throw new AppError(StatusCodes.BAD_REQUEST, "Invalid enrollment status");
  }

  const enrollment = await Enrollment.findOne({
    _id: { $eq: new Types.ObjectId(enrollmentId) },
  });

  if (!enrollment) {
    throw new AppError(StatusCodes.NOT_FOUND, "Enrollment not found");
  }

  if (enrollment.isDeleted) {
    throw new AppError(StatusCodes.GONE, "Enrollment has been deleted");
  }

  // Prevent backward or illegal status transitions.
  // Once an enrollment leaves PENDING it must not regress.
  if (enrollment.status !== ENROLLMENT_STATUS.PENDING) {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      `Cannot change status from ${enrollment.status}. Only PENDING enrollments can be updated.`,
    );
  }

  const updatedEnrollment = await Enrollment.findOneAndUpdate(
    { _id: { $eq: new Types.ObjectId(enrollmentId) } },
    { status },
    { returnDocument: "after", runValidators: true },
  )
    .populate("user", "name email phone")
    .populate("workshop", "title price")
    .populate("payment", "status amount transactionId");

  await auditLogger({
    action: AuditAction.UPDATE,
    collectionName: "Enrollment",
    documentId: enrollmentId,
    performedBy: userId,
    changes: { status },
  });

  return updatedEnrollment;
};

const cancelEnrollment = async (enrollmentId: string, userId: string) => {
  // Atomic: check ownership + status AND update in a single operation to prevent
  // both race conditions and write-then-authorize vulnerabilities.
  const updatedEnrollment = await Enrollment.findOneAndUpdate(
    {
      _id: new Types.ObjectId(enrollmentId),
      user: new Types.ObjectId(userId),
      status: { $in: [ENROLLMENT_STATUS.PENDING, ENROLLMENT_STATUS.COMPLETE] },
    },
    { status: ENROLLMENT_STATUS.CANCEL },
    { returnDocument: "after", runValidators: true },
  );

  if (!updatedEnrollment) {
    // The atomic query included both userId and allowed statuses; a null result
    // means ownership, status, or existence failed. Re-fetch to give a specific
    // error message (the user field is immutable so there is no TOCTOU concern).
    const existing = await Enrollment.findById(enrollmentId);
    if (!existing) {
      throw new AppError(StatusCodes.NOT_FOUND, "Enrollment not found");
    }
    if (existing.isDeleted) {
      throw new AppError(StatusCodes.GONE, "Enrollment has been deleted");
    }
    if (String(existing.user) !== userId) {
      throw new AppError(
        StatusCodes.FORBIDDEN,
        "You can only cancel your own enrollments",
      );
    }
    if (
      existing.status !== ENROLLMENT_STATUS.PENDING &&
      existing.status !== ENROLLMENT_STATUS.COMPLETE
    ) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "Only pending or completed enrollments can be cancelled",
      );
    }
    throw new AppError(StatusCodes.NOT_FOUND, "Enrollment not found");
  }

  // Decrement the workshop's currentEnrollments counter
  if (updatedEnrollment.workshop) {
    await WorkShop.findByIdAndUpdate(updatedEnrollment.workshop, {
      $inc: { currentEnrollments: -1 },
    });
  }

  await auditLogger({
    action: AuditAction.UPDATE,
    collectionName: "Enrollment",
    documentId: enrollmentId,
    performedBy: userId,
    changes: { status: ENROLLMENT_STATUS.CANCEL },
  });

  return updatedEnrollment;
};

const EnrollmentService = {
  createEnrollment,
  getUserEnrollments,
  getSingleEnrollment,
  getAllEnrollments,
  updateEnrollmentStatus,
  cancelEnrollment,
};

export default EnrollmentService;
