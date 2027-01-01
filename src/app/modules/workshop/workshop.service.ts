import { StatusCodes } from "http-status-codes";
import { JwtPayload } from "jsonwebtoken";
import { deleteImageFromCloudinary } from "../../config/cloudinary.config.js";
import AppError from "../../errorHelpers/AppError.js";
import auditLogger from "../../utils/auditLogger.js";
import logger from "../../utils/logger.js";
import {
  buildCatalogCacheKey,
  getCachedCatalog,
  invalidateCatalogCache,
  setCachedCatalog,
} from "../../utils/catalogCache.js";
import QueryBuilder from "../../utils/queryBuilder.js";
import { ISoftDelete } from "../../utils/softDeletePlugin.js";
import { AuditAction } from "../audit/audit.interface.js";
import { isAdminRole } from "../user/user.interface.js";
import {
  levelSearchableFields,
  workshopSearchableFields,
} from "./workshop.constant.js";
import { ILevel, IWorkshop } from "./workshop.interface.js";
import { Level, WorkShop } from "./workshop.model.js";

// Public catalog cache TTLs. Workshops change rarely but seat/price edits
// should show quickly, so 60s (as before); levels change even less, 120s.
// Write invalidation below is the primary freshness mechanism, TTL is the
// backstop. Only public, unauthenticated reads are cached.
const WORKSHOP_CACHE_TTL = 60;
const LEVEL_CACHE_TTL = 120;

const invalidateWorkshopCache = async () => {
  await invalidateCatalogCache("workshops:*");
};

const invalidateLevelCache = async () => {
  await invalidateCatalogCache("levels:*");
};

const createLevel = async (payload: ILevel) => {
  if (!payload || typeof payload.name !== "string") {
    throw new AppError(StatusCodes.BAD_REQUEST, "Invalid level name");
  }

  const existingLevel = await Level.findOne({ name: { $eq: payload.name } });

  if (existingLevel) {
    throw new AppError(StatusCodes.BAD_REQUEST, "Level already exists");
  }

  const level = await Level.create(payload);
  await invalidateLevelCache();

  await auditLogger({
    action: AuditAction.CREATE,
    collectionName: "Level",
    documentId: level._id,
  });

  return level;
};

const getSingleLevel = async (id: string) => {
  const cacheKey = `levels:detail:${id}`;
  const cached = await getCachedCatalog<{ data: ILevel }>(cacheKey);
  if (cached) return cached;

  const level = await Level.findById(id).lean();

  if (!level) {
    throw new AppError(StatusCodes.NOT_FOUND, "Level not found");
  }

  const result = { data: level as unknown as ILevel };
  await setCachedCatalog(cacheKey, result, LEVEL_CACHE_TTL);
  return result;
};

const getAllLevels = async (query: Record<string, string>) => {
  const cacheKey = buildCatalogCacheKey("levels:list", query);
  const cached =
    await getCachedCatalog<{ data: ILevel[]; meta: { page: number; limit: number; total: number; totalPage: number } }>(cacheKey);
  if (cached) return cached;

  const queryBuilder = new QueryBuilder(Level.find(), query);

  const levels = queryBuilder
    .search(levelSearchableFields)
    .filter(["name"])
    .sort()
    .fields()
    .paginate()
    .lean();

  const [data, meta] = await Promise.all([
    levels.build(),
    queryBuilder.getMeta(),
  ]);

  const result = { data, meta };
  await setCachedCatalog(cacheKey, result, LEVEL_CACHE_TTL);
  return result;
};

const updateLevel = async (id: string, payload: Partial<ILevel>) => {
  const existingLevel = await Level.findById(id);

  if (!existingLevel) {
    throw new AppError(StatusCodes.NOT_FOUND, "Level not found");
  }

  if (payload.name && payload.name !== existingLevel.name) {
    if (typeof payload.name !== "string") {
      throw new AppError(StatusCodes.BAD_REQUEST, "Invalid level name");
    }

    const duplicateLevel = await Level.findOne({ name: { $eq: payload.name } });

    if (duplicateLevel) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "Level with this name already exists",
      );
    }
  }

  const updateData: Partial<ILevel> = {};
  if (typeof payload.name === "string") {
    updateData.name = payload.name;
  }

  const updatedLevel = await Level.findByIdAndUpdate(id, updateData, {
    returnDocument: "after",
  });

  await invalidateLevelCache();

  await auditLogger({
    action: AuditAction.UPDATE,
    collectionName: "Level",
    documentId: id,
    changes: updateData,
  });

  return updatedLevel;
};

const deleteLevel = async (id: string) => {
  const existingLevel = await Level.findById(id);

  if (!existingLevel) {
    throw new AppError(StatusCodes.NOT_FOUND, "Level not found");
  }

  const linkedWorkshops = await WorkShop.countDocuments({ level: id });
  if (linkedWorkshops > 0) {
    throw new AppError(
      StatusCodes.CONFLICT,
      `Cannot delete level because it is referenced by ${linkedWorkshops} workshop(s)`,
    );
  }

  await auditLogger({
    action: AuditAction.DELETE,
    collectionName: "Level",
    documentId: existingLevel._id,
  });

  const result = await (existingLevel as unknown as ISoftDelete).softDelete();
  await invalidateLevelCache();
  return result;
};

const createWorkshop = async (payload: IWorkshop) => {
  if (typeof payload.title !== "string") {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      "Workshop title must be a string",
    );
  }

  const existingWorkshop = await WorkShop.findOne({
    title: { $eq: payload.title },
  });

  if (existingWorkshop) {
    throw new AppError(StatusCodes.BAD_REQUEST, "Workshop already exists");
  }

  const workshop = await WorkShop.create(payload);

  await auditLogger({
    action: AuditAction.CREATE,
    collectionName: "WorkShop",
    documentId: workshop._id,
  });

  await invalidateWorkshopCache();

  return workshop;
};

const getSingleWorkshop = async (slug: string) => {
  // Slug-only lookup — the route is /workshop/:slug, not /workshop/:id.
  // Using slugOrId with an $or clause could match an _id when a slug
  // accidentally looks like a valid ObjectId hex string.
  const cacheKey = `workshops:detail:${slug}`;
  const cached = await getCachedCatalog<{ data: IWorkshop }>(cacheKey);
  if (cached) return cached;

  const workshop = await WorkShop.findOne({ slug })
    .populate("createdBy", "name email picture expertise bio")
    .lean();

  if (!workshop) {
    throw new AppError(StatusCodes.NOT_FOUND, "Workshop not found");
  }

  const result = { data: workshop as unknown as IWorkshop };
  await setCachedCatalog(cacheKey, result, WORKSHOP_CACHE_TTL);
  return result;
};

const getAllWorkshops = async (query: Record<string, string>) => {
  const cacheKey = buildCatalogCacheKey("workshops:list", query);
  const cached =
    await getCachedCatalog<{ data: IWorkshop[]; meta: { page: number; limit: number; total: number; totalPage: number } }>(cacheKey);
  if (cached) return cached;

  const queryBuilder = new QueryBuilder(WorkShop.find(), query);

  const workshops = queryBuilder
    .search(workshopSearchableFields)
    .filter(["category", "level", "price", "location", "startDate"])
    .sort()
    .fields()
    .paginate()
    .lean();

  const [data, meta] = await Promise.all([
    workshops.build(),
    queryBuilder.getMeta(),
  ]);

  const result = {
    data,
    meta,
  };

  await setCachedCatalog(cacheKey, result, WORKSHOP_CACHE_TTL);

  return result;
};

const updateWorkshop = async (
  id: string,
  payload: Partial<IWorkshop>,
  currentUser: JwtPayload,
) => {
  const existingWorkshop = await WorkShop.findById(id);

  if (!existingWorkshop) {
    throw new AppError(StatusCodes.NOT_FOUND, "Workshop not found");
  }

  // Ownership check
  const isAdmin = isAdminRole(currentUser.role);
  const isOwner = existingWorkshop.createdBy?.toString() === currentUser.userId;

  if (!isAdmin && !isOwner) {
    throw new AppError(
      StatusCodes.FORBIDDEN,
      "You are not authorized to update this workshop",
    );
  }

  const title = payload.title;

  if (title && typeof title !== "string") {
    throw new AppError(StatusCodes.BAD_REQUEST, "Invalid title format");
  }

  // Build a safe update object from a whitelist of allowed fields
  const safePayload: Partial<IWorkshop> = {};

  if (typeof payload.title === "string") {
    safePayload.title = payload.title;
  }

  if (safePayload.title && safePayload.title !== existingWorkshop.title) {
    const duplicateWorkshop = await WorkShop.findOne({
      title: { $eq: safePayload.title },
    });

    if (duplicateWorkshop) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "Workshop with this title already exists",
      );
    }
  }

  if (typeof payload.description === "string") {
    safePayload.description = payload.description;
  }
  if (typeof payload.location === "string") {
    safePayload.location = payload.location;
  }
  if (typeof payload.price === "number") {
    safePayload.price = payload.price;
  }
  if (payload.startDate !== undefined) {
    if (typeof payload.startDate === "string") {
      safePayload.startDate = new Date(payload.startDate);
    } else if (payload.startDate instanceof Date) {
      safePayload.startDate = payload.startDate;
    } else {
      throw new AppError(StatusCodes.BAD_REQUEST, "Invalid startDate format");
    }
  }

  if (payload.endDate !== undefined) {
    if (typeof payload.endDate === "string") {
      safePayload.endDate = new Date(payload.endDate);
    } else if (payload.endDate instanceof Date) {
      safePayload.endDate = payload.endDate;
    } else {
      throw new AppError(StatusCodes.BAD_REQUEST, "Invalid endDate format");
    }
  }
  if (Array.isArray(payload.whatYouLearn)) {
    const sanitizedWhatYouLearn = payload.whatYouLearn.filter(
      (item): item is string => typeof item === "string",
    );
    if (
      sanitizedWhatYouLearn.length !== payload.whatYouLearn.length &&
      payload.whatYouLearn.length > 0
    ) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "Invalid whatYouLearn format",
      );
    }
    safePayload.whatYouLearn = sanitizedWhatYouLearn;
  }
  if (Array.isArray(payload.prerequisites)) {
    const sanitizedPrerequisites = payload.prerequisites.filter(
      (item): item is string => typeof item === "string",
    );
    if (
      sanitizedPrerequisites.length !== payload.prerequisites.length &&
      payload.prerequisites.length > 0
    ) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "Invalid prerequisites format",
      );
    }
    safePayload.prerequisites = sanitizedPrerequisites;
  }
  if (Array.isArray(payload.benefits)) {
    const sanitizedBenefits = payload.benefits.filter(
      (item): item is string => typeof item === "string",
    );
    if (
      sanitizedBenefits.length !== payload.benefits.length &&
      payload.benefits.length > 0
    ) {
      throw new AppError(StatusCodes.BAD_REQUEST, "Invalid benefits format");
    }
    safePayload.benefits = sanitizedBenefits;
  }
  if (Array.isArray(payload.syllabus)) {
    const sanitizedSyllabus = payload.syllabus.filter(
      (item): item is string => typeof item === "string",
    );
    if (
      sanitizedSyllabus.length !== payload.syllabus.length &&
      payload.syllabus.length > 0
    ) {
      throw new AppError(StatusCodes.BAD_REQUEST, "Invalid syllabus format");
    }
    safePayload.syllabus = sanitizedSyllabus;
  }
  if (typeof payload.maxSeats === "number") {
    safePayload.maxSeats = payload.maxSeats;
  }
  if (typeof payload.minAge === "number") {
    safePayload.minAge = payload.minAge;
  }
  if (payload.category !== undefined) {
    safePayload.category = payload.category;
  }
  if (payload.level !== undefined) {
    safePayload.level = payload.level;
  }

  // Handle image updates (merging, deleting, and validating)
  const { finalImages, imagesToDelete } = processWorkshopImages(
    existingWorkshop.images || [],
    payload.images,
    payload.deleteImages,
  );

  if (payload.images || payload.deleteImages) {
    safePayload.images = finalImages;
  }

  const updatedWorkshop = await WorkShop.findByIdAndUpdate(id, safePayload, {
    returnDocument: "after",
  });

  await auditLogger({
    action: AuditAction.UPDATE,
    collectionName: "WorkShop",
    documentId: id,
    changes: safePayload,
  });

  if (imagesToDelete.length > 0) {
    const results = await Promise.allSettled(
      imagesToDelete.map((url) => deleteImageFromCloudinary(url)),
    );

    const failures = results.filter((r) => r.status === "rejected");
    if (failures.length > 0) {
      logger.error({
        msg: `Failed to delete ${failures.length} images from Cloudinary`,
      });
    }
  }

  await invalidateWorkshopCache();

  return updatedWorkshop;
};

/**
 * Helper to process workshop image updates.
 * Handles merging new images, filtering deletions, and URL validation.
 */
const processWorkshopImages = (
  existingImages: string[],
  newImages?: string[],
  deleteImages?: string[],
) => {
  const imagesToDelete: string[] = [];
  let currentImages = [...existingImages];

  // 1. Identify images to delete (must exist in current list)
  if (deleteImages && deleteImages.length > 0) {
    deleteImages.forEach((url) => {
      if (currentImages.includes(url)) {
        imagesToDelete.push(url);
      }
    });
    currentImages = currentImages.filter(
      (img) => !imagesToDelete.includes(img),
    );
  }

  // 2. Add new images (avoid duplicates and validate URLs)
  if (newImages && newImages.length > 0) {
    const isValidUrl = (url: string) => {
      try {
        new URL(url);
        return true;
      } catch {
        return false;
      }
    };

    const validNewImages = newImages
      .filter((img) => typeof img === "string" && isValidUrl(img))
      .filter((img) => !currentImages.includes(img));

    currentImages = [...currentImages, ...validNewImages];
  }

  return {
    finalImages: currentImages,
    imagesToDelete,
  };
};

const deleteWorkshop = async (id: string, currentUser: JwtPayload) => {
  const existingWorkshop = await WorkShop.findById(id);

  if (!existingWorkshop) {
    throw new AppError(StatusCodes.NOT_FOUND, "Workshop not found");
  }

  // Ownership check
  const isAdmin = isAdminRole(currentUser.role);
  const isOwner = existingWorkshop.createdBy?.toString() === currentUser.userId;

  if (!isAdmin && !isOwner) {
    throw new AppError(
      StatusCodes.FORBIDDEN,
      "You are not authorized to delete this workshop",
    );
  }

  await auditLogger({
    action: AuditAction.DELETE,
    collectionName: "WorkShop",
    documentId: existingWorkshop._id,
  });

  const result = await (
    existingWorkshop as unknown as ISoftDelete
  ).softDelete();

  await invalidateWorkshopCache();

  return result;
};

const WorkshopService = {
  createLevel,
  getSingleLevel,
  getAllLevels,
  updateLevel,
  deleteLevel,
  createWorkshop,
  getSingleWorkshop,
  getAllWorkshops,
  updateWorkshop,
  deleteWorkshop,
};

export default WorkshopService;
