import { StatusCodes } from "http-status-codes";
import { deleteImageFromCloudinary } from "../../config/cloudinary.config.js";
import AppError from "../../errorHelpers/AppError.js";
import logger from "../../utils/logger.js";
import {
  buildCatalogCacheKey,
  getCachedCatalog,
  invalidateCatalogCache,
  setCachedCatalog,
} from "../../utils/catalogCache.js";
import QueryBuilder from "../../utils/queryBuilder.js";
import { ISoftDelete } from "../../utils/softDeletePlugin.js";
import { WorkShop } from "../workshop/workshop.model.js";
import { categorySearchableFields } from "./category.constant.js";
import { ICategory } from "./category.interface.js";
import { Category } from "./category.model.js";

// Categories are public catalog data that changes rarely: 120s TTL with
// invalidation on every category mutation (TTL is only the backstop).
const CATEGORY_CACHE_TTL = 120;

const invalidateCategoryCache = async () => {
  await invalidateCatalogCache("categories:*");
};

const createCategory = async (payload: ICategory) => {
  if (typeof payload.name !== "string") {
    throw new AppError(StatusCodes.BAD_REQUEST, "Invalid category name");
  }

  const existingCategory = await Category.findOne({
    name: { $eq: payload.name },
  });

  if (existingCategory) {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      "A Category with this name already exists",
    );
  }

  const slug = payload.name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const category = await Category.create({ ...payload, slug });
  await invalidateCategoryCache();
  return category;
};

const getSingleCategory = async (slug: string) => {
  const cacheKey = `categories:detail:${slug}`;
  const cached = await getCachedCatalog<{ data: ICategory }>(cacheKey);
  if (cached) return cached;

  const category = await Category.findOne({ slug }).lean();
  if (!category) {
    throw new AppError(StatusCodes.NOT_FOUND, "Category not found");
  }
  const result = { data: category as unknown as ICategory };
  await setCachedCatalog(cacheKey, result, CATEGORY_CACHE_TTL);
  return result;
};

const getAllCategories = async (query: Record<string, string>) => {
  const cacheKey = buildCatalogCacheKey("categories:list", query);
  const cached =
    await getCachedCatalog<{ data: ICategory[]; meta: { page: number; limit: number; total: number; totalPage: number } }>(cacheKey);
  if (cached) return cached;

  const queryBuilder = new QueryBuilder(Category.find(), query);

  const categoriesData = queryBuilder
    .search(categorySearchableFields)
    .filter(["name", "slug"])
    .sort()
    .fields()
    .paginate()
    .lean();

  const [data, meta] = await Promise.all([
    categoriesData.build(),
    queryBuilder.getMeta(),
  ]);

  const result = { data, meta };
  await setCachedCatalog(cacheKey, result, CATEGORY_CACHE_TTL);
  return result;
};

const updateCategory = async (id: string, payload: Partial<ICategory>) => {
  const existingCategory = await Category.findById(id);
  if (!existingCategory) {
    throw new AppError(StatusCodes.NOT_FOUND, "Category not found");
  }
  // 1. Validation: Name specific checks
  // We copy to a local variable to handle trimming without mutating the original payload
  let payloadName = payload.name;

  if (payloadName !== undefined) {
    if (typeof payloadName !== "string") {
      throw new AppError(StatusCodes.BAD_REQUEST, "Invalid category name");
    }

    const trimmedName = payloadName.trim();

    if (trimmedName.length === 0) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "Category name cannot be empty",
      );
    }

    // Update our local variable to the clean version
    payloadName = trimmedName;
  }

  // 2. Duplicate Check: Only run if name is being updated.
  if (payloadName) {
    const duplicateCategory = await Category.findOne({
      name: { $eq: payloadName },
      _id: { $ne: id },
    });

    if (duplicateCategory) {
      throw new AppError(
        StatusCodes.BAD_REQUEST,
        "A Category with this name already exists",
      );
    }
  }

  // 3. Prepare update data
  const updateData: Partial<ICategory> = {};

  if (payloadName !== undefined) {
    updateData.name = payloadName;
    // Robust slug generation
    updateData.slug = payloadName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  }

  if (payload.thumbnail !== undefined) {
    updateData.thumbnail = payload.thumbnail;
  }

  if (payload.description !== undefined) {
    updateData.description = payload.description;
  }

  // 4. Update & existence check in one go
  const updatedCategory = await Category.findByIdAndUpdate(
    id,
    { $set: updateData },
    {
      returnDocument: "after",
      runValidators: true,
    },
  );

  if (!updatedCategory) {
    throw new AppError(StatusCodes.NOT_FOUND, "Category not found");
  }

  await invalidateCategoryCache();

  if (payload.thumbnail && existingCategory.thumbnail) {
    try {
      await deleteImageFromCloudinary(existingCategory.thumbnail);
    } catch (error) {
      // Log error but don't fail the request - category update already succeeded
      logger.error({
        msg: "Failed to delete old thumbnail from Cloudinary",
        err: error,
      });
    }
  }

  return updatedCategory;
};

const deleteCategory = async (id: string) => {
  const existingCategory = await Category.findById(id);
  if (!existingCategory) {
    throw new AppError(StatusCodes.NOT_FOUND, "Category not found");
  }

  // Guard: Prevent deleting a category that has associated workshops
  const workshopCount = await WorkShop.countDocuments({
    category: { $eq: id },
    isDeleted: { $ne: true },
  });

  if (workshopCount > 0) {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      `Cannot delete category: ${workshopCount} workshop(s) are still using it. Reassign or delete them first.`,
    );
  }

  await (existingCategory as unknown as ISoftDelete).softDelete();
  await invalidateCategoryCache();
  return null;
};

const CategoryService = {
  createCategory,
  getSingleCategory,
  getAllCategories,
  updateCategory,
  deleteCategory,
};

export default CategoryService;
