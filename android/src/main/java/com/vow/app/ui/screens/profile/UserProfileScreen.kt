package com.vow.app.ui.screens.profile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.User
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes
import coil.compose.AsyncImage

@Composable
fun UserProfileScreen(
    userId: String
) {
    val user = remember { getMockUser() }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        // Top bar
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            androidx.compose.material3.IconButton(onClick = { /* navigate back */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.ArrowBack, "Back", tint = VowColors.OnBackground, modifier = Modifier.size(24.dp))
            }
            androidx.compose.foundation.layout.Spacer(modifier = Modifier.weight(1f))
            Text("Profile", fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
            androidx.compose.foundation.layout.Spacer(modifier = Modifier.weight(1f))
            androidx.compose.material3.IconButton(onClick = { /* report/block */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.MoreVert, "More", tint = VowColors.OnSurface, modifier = Modifier.size(24.dp))
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                // Photos carousel
                androidx.compose.foundation.lazy.LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(user.photos) { photo ->
                        AsyncImage(
                            model = photo.url,
                            contentDescription = "${user.name}'s photo",
                            modifier = Modifier
                                .width(280.dp)
                                .height(400.dp)
                                .clip(VowShapes.large),
                            contentScale = androidx.compose.foundation.layout.ContentScale.Crop
                        )
                    }
                }
            }

            item {
                // Info
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text("${user.name}, ${user.getAge()}", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        if (user.isVerified) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(androidx.compose.material.icons.Icons.Default.Verified, "", tint = VowColors.VerifiedBlue, modifier = Modifier.size(20.dp))
                                Text("Verified", fontSize = 14.sp, color = VowColors.VerifiedBlue)
                            }
                        }
                    }

                    if (user.distanceKm != null) {
                        Text("${user.distanceKm} km away", fontSize = 16.sp, color = VowColors.OnSurfaceVariant)
                    }

                    user.bio?.let { bio ->
                        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(top = 16.dp))
                        Text(bio, fontSize = 16.sp, color = VowColors.OnSurface)
                    }

                    // Interests
                    if (user.interests.isNotEmpty()) {
                        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(top = 16.dp))
                        Text("Interests", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                        androidx.compose.foundation.lazy.LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(user.interests) { interest ->
                                androidx.compose.material3.Chip(
                                    onClick = { },
                                    colors = androidx.compose.material3.ChipDefaults.chipColors(containerColor = VowColors.SurfaceVariant)
                                ) {
                                    Text(interest, fontSize = 14.sp)
                                }
                            }
                        }
                    }

                    // Values
                    if (user.values.isNotEmpty()) {
                        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(top = 16.dp))
                        Text("Values", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                        androidx.compose.foundation.lazy.LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(user.values) { value ->
                                androidx.compose.material3.Chip(
                                    onClick = { },
                                    colors = androidx.compose.material3.ChipDefaults.chipColors(
                                        containerColor = VowColors.Secondary.copy(alpha = 0.1f),
                                        contentColor = VowColors.Secondary
                                    )
                                ) {
                                    Text(value, fontSize = 14.sp)
                                }
                            }
                        }
                    }

                    // Family goals
                    androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(top = 16.dp))
                    VStack(spacing = 8.dp) {
                        Row(
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text("Family Goals", fontSize = 14.sp, color = VowColors.OnSurfaceVariant)
                            Text(user.familyGoals.value.capitalize(), fontSize = 14.sp, color = VowColors.OnBackground, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                        }
                        Row(
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text("Children", fontSize = 14.sp, color = VowColors.OnSurfaceVariant)
                            Text(when (user.wantChildren) {
                                com.vow.app.data.model.WantChildren.YES -> "Yes, definitely"
                                com.vow.app.data.model.WantChildren.MAYBE -> "Maybe someday"
                                com.vow.app.data.model.WantChildren.NOT_SURE -> "Not sure"
                                com.vow.app.data.model.WantChildren.NO -> "No, don't want"
                            }, fontSize = 14.sp, color = VowColors.OnBackground, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                        }
                        Row(
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text("Relationship Type", fontSize = 14.sp, color = VowColors.OnSurfaceVariant)
                            Text(when (user.relationshipType) {
                                com.vow.app.data.model.RelationshipType.SERIOUS -> "Serious, long-term"
                                com.vow.app.data.model.RelationshipType.MARRIAGE -> "Marriage-minded"
                                com.vow.app.data.model.RelationshipType.OPEN -> "Open to possibilities"
                            }, fontSize = 14.sp, color = VowColors.OnBackground, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                        }
                    }
                }
            }

            item {
                // Actions
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Button(
                        onClick = { /* pass */ },
                        modifier = Modifier.weight(1f),
                        colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                            containerColor = VowColors.SurfaceVariant,
                            contentColor = VowColors.OnSurface
                        ),
                        shape = VowShapes.full
                    ) {
                        Icon(androidx.compose.material.icons.Icons.Default.Close, "Pass", tint = VowColors.PassGray, modifier = Modifier.size(24.dp))
                    }

                    Button(
                        onClick = { /* super like */ },
                        modifier = Modifier.size(56.dp),
                        colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                            containerColor = VowColors.SuperLikeBlue,
                            contentColor = VowColors.OnPrimary
                        ),
                        shape = VowShapes.circle
                    ) {
                        Icon(androidx.compose.material.icons.Icons.Default.Star, "Super Like", modifier = Modifier.size(24.dp))
                    }

                    Button(
                        onClick = { /* like */ },
                        modifier = Modifier.weight(1f),
                        colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                            containerColor = VowColors.Primary,
                            contentColor = VowColors.OnPrimary
                        ),
                        shape = VowShapes.full
                    ) {
                        Icon(androidx.compose.material.icons.Icons.Default.Favorite, "Like", tint = VowColors.OnPrimary, modifier = Modifier.size(24.dp))
                    }
                }
            }
        }
    }
}

@Composable
fun VStack(
    modifier: Modifier = Modifier,
    spacing: androidx.compose.ui.unit.Dp = 0.dp,
    content: @Composable () -> Unit
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(spacing), content = content)
}

fun getMockUser(): User {
    return com.vow.app.data.model.User(
        id = "1",
        email = "sarah@example.com",
        name = "Sarah",
        gender = com.vow.app.data.model.Gender.FEMALE,
        birthDate = "1995-05-15",
        lookingFor = com.vow.app.data.model.LookingFor.MEN,
        bio = "Love hiking, photography, and trying new restaurants. Looking for someone to share adventures with!",
        photos = listOf(
            com.vow.app.data.model.Photo("1", "https://picsum.photos/seed/sarah1/400/600", null, true, false, "approved", 0),
            com.vow.app.data.model.Photo("2", "https://picsum.photos/seed/sarah2/400/600", null, false, false, "approved", 1)
        ),
        interests = listOf("Travel", "Photography", "Hiking", "Cooking"),
        values = listOf("Honesty", "Adventure", "Kindness"),
        familyGoals = com.vow.app.data.model.FamilyGoals.MARRIAGE,
        wantChildren = com.vow.app.data.model.WantChildren.MAYBE,
        relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
        location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
        distanceKm = 5,
        isVerified = true,
        isPremium = true,
        isOnline = true,
        lastActive = null,
        matchPercentage = 92,
        createdAt = "2024-01-15T10:00:00Z",
        updatedAt = "2024-01-15T10:00:00Z"
    )
}