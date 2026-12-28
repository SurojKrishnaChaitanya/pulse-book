import type { ClientSession, Types } from 'mongoose';
import { User, type IUser, type Role } from '../models/user.model.js';

export interface CreateUserData {
  email: string;
  passwordHash: string;
  fullName: string;
  role: Role;
  timezone: string;
}

export async function findUserByEmailWithPassword(
  email: string,
  session?: ClientSession,
): Promise<IUser | null> {
  const query = User.findOne({ email }).select('+passwordHash');
  if (session) {
    query.session(session);
  }
  return query.lean<IUser>().exec();
}

export async function findUserByEmail(email: string, session?: ClientSession): Promise<IUser | null> {
  const query = User.findOne({ email });
  if (session) {
    query.session(session);
  }
  return query.lean<IUser>().exec();
}

export async function findUserById(
  id: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IUser | null> {
  const query = User.findById(id);
  if (session) {
    query.session(session);
  }
  return query.lean<IUser>().exec();
}

export async function findUsersByIds(
  ids: readonly Types.ObjectId[],
  session?: ClientSession,
): Promise<IUser[]> {
  if (ids.length === 0) {
    return [];
  }
  const query = User.find({ _id: { $in: [...ids] } });
  if (session) {
    query.session(session);
  }
  return query.lean<IUser[]>().exec();
}

export async function createUser(data: CreateUserData, session?: ClientSession): Promise<IUser> {
  if (session) {
    const [created] = await User.create([data], { session });
    if (!created) {
      throw new Error('Failed to create user inside transaction');
    }
    return created.toObject();
  }
  const created = await User.create(data);
  return created.toObject();
}
