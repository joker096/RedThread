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
import androidx.compose.material3.TextButton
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
fun ProfileScreen(
    onEditProfile: () -> Unit,
    onSettings: () -> Unit,
    onLogout: () -> Unit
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
            Text("Profile", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
            androidx.compose.material3.IconButton(onClick = onSettings) {
                Icon(androidx.compose.material.icons.Icons.Default.Settings, "Settings", tint = VowColors.OnSurface, modifier = Modifier.size(24.dp))
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                // Profile header
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.large,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        // Cover photo
                        AsyncImage(
                            model = "https://picsum.photos/seed/cover/800/200",
                            contentDescription = "Cover",
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(160.dp)
                                .clip(VowShapes.large),
                            contentScale = androidx.compose.foundation.layout.ContentScale.Crop
                        )

                        // Profile photo and info
                        Box(
                            modifier = Modifier.padding(16.dp)
                        ) {
                            Row(
                                verticalAlignment = Alignment.Bottom,
                                horizontalArrangement = Arrangement.spacedBy(16.dp)
                            ) {
                                // Profile photo
                                AsyncImage(
                                    model = user.getMainPhotoUrl() ?: "",
                                    contentDescription = user.name,
                                    modifier = Modifier
                                        .size(96.dp)
                                        .clip(VowShapes.medium)
                                        .border(4.dp, VowColors.Surface, VowShapes.medium),
                                    contentScale = androidx.compose.foundation.layout.ContentScale.Crop
                                )

                                Column(
                                    verticalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        Text("${user.name}, ${user.getAge()}", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                                        if (user.isVerified) {
                                            Icon(androidx.compose.material.icons.Icons.Default.Verified, "", tint = VowColors.VerifiedBlue, modifier = Modifier.size(20.dp))
                                            Text("Verified", fontSize = 14.sp, color = VowColors.VerifiedBlue)
                                        }
                                    }
                                    if (user.isPremium) {
                                        androidx.compose.material3.Chip(
                                            onClick = { },
                                            colors = androidx.compose.material3.ChipDefaults.chipColors(
                                                containerColor = VowColors.PremiumGold.copy(alpha = 0.2f),
                                                contentColor = VowColors.PremiumGold
                                            )
                                        ) {
                                            Icon(androidx.compose.material.icons.Icons.Default.Star, "", tint = VowColors.PremiumGold, modifier = Modifier.size(16.dp))
                                            Text("Premium", fontSize = 12.sp, color = VowColors.PremiumGold)
                                        }
                                    }
                                }
                            }
                        }

                        // Stats
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                            horizontalArrangement = Arrangement.SpaceEvenly
                        ) {
                            StatItem("Matches", "12")
                            androidx.compose.foundation.layout.Divider(color = VowColors.Divider, thickness = 1.dp, modifier = Modifier.height(32.dp))
                            StatItem("Likes", "45")
                            androidx.compose.foundation.layout.Divider(color = VowColors.Divider, thickness = 1.dp, modifier = Modifier.height(32.dp))
                            StatItem("Views", "230")
                        }

                        // Edit profile button
                        Button(
                            onClick = onEditProfile,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, bottom = 16.dp),
                            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                                containerColor = VowColors.Primary,
                                contentColor = VowColors.OnPrimary
                            ),
                            shape = VowShapes.medium
                        ) {
                            Text("Edit Profile", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                        }
                    }
                }
            }

            item {
                // About
                if (user.bio != null) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = VowShapes.medium,
                        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("About Me", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                            Text(user.bio!!, fontSize = 16.sp, color = VowColors.OnSurface)
                        }
                    }
                }
            }

            item {
                // Interests
                if (user.interests.isNotEmpty()) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = VowShapes.medium,
                        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Text("Interests", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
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
                    }
                }
            }

            item {
                // Values
                if (user.values.isNotEmpty()) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = VowShapes.medium,
                        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Text("Values", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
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
                    }
                }
            }

            item {
                // Family goals
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("Family & Relationship", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        VStack(spacing = 4.dp) {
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
            }

            item {
                // Verification
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(androidx.compose.material.icons.Icons.Default.Shield, "", tint = VowColors.VerifiedBlue, modifier = Modifier.size(24.dp).padding(end = 12.dp))
                                Column {
                                    Text("Identity Verification", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                                    Text("Verified profiles get more matches", fontSize = 12.sp, color = VowColors.OnSurfaceVariant)
                                }
                            }
                            if (user.isVerified) {
                                androidx.compose.material3.Chip(
                                    onClick = { },
                                    colors = androidx.compose.material3.ChipDefaults.chipColors(
                                        containerColor = VowColors.VerifiedBlue.copy(alpha = 0.1f),
                                        contentColor = VowColors.VerifiedBlue
                                    )
                                ) {
                                    Text("Verified", fontSize = 12.sp)
                                }
                            } else {
                                TextButton(onClick = { /* start verification */ }) {
                                    Text("Get Verified", color = VowColors.Primary)
                                }
                            }
                        }
                    }
                }
            }

            item {
                // Premium
                if (!user.isPremium) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = VowShapes.medium,
                        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(androidx.compose.material.icons.Icons.Default.Star, "", tint = VowColors.PremiumGold, modifier = Modifier.size(24.dp).padding(end = 12.dp))
                                Column {
                                    Text("Upgrade to Premium", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                                    Text("Unlimited likes, see who likes you, and more", fontSize = 12.sp, color = VowColors.OnSurfaceVariant)
                                }
                            }
                            Button(onClick = { /* upgrade */ }, colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = VowColors.PremiumGold, contentColor = VowColors.OnBackground)) {
                                Text("Upgrade Now")
                            }
                        }
                    }
                }
            }

            item {
                // Logout
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    TextButton(
                        onClick = onLogout,
                        modifier = Modifier.fillMaxWidth().padding(16.dp)
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(androidx.compose.material.icons.Icons.Default.Logout, "", tint = VowColors.ErrorRed, modifier = Modifier.size(20.dp).padding(end = 12.dp))
                            Text("Log Out", fontSize = 16.sp, color = VowColors.ErrorRed, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun StatItem(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.Primary)
        Text(label, fontSize = 12.sp, color = VowColors.OnSurfaceVariant)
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
        id = "current_user",
        email = "user@example.com",
        name = "Alex",
        gender = com.vow.app.data.model.Gender.MALE,
        birthDate = "1994-03-10",
        lookingFor = com.vow.app.data.model.LookingFor.WOMEN,
        bio = "Love hiking, photography, and trying new restaurants. Looking for someone to share adventures with!",
        photos = listOf(
            com.vow.app.data.model.Photo("1", "https://picsum.photos/seed/alex1/400/600", null, true, false, "approved", 0)
        ),
        interests = listOf("Travel", "Photography", "Hiking", "Cooking"),
        values = listOf("Honesty", "Adventure", "Kindness"),
        familyGoals = com.vow.app.data.model.FamilyGoals.MARRIAGE,
        wantChildren = com.vow.app.data.model.WantChildren.MAYBE,
        relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
        location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
        distanceKm = null,
        isVerified = true,
        isPremium = false,
        isOnline = true,
        lastActive = null,
        matchPercentage = null,
        createdAt = "2024-01-01T10:00:00Z",
        updatedAt = "2024-01-01T10:00:00Z"
    )
}